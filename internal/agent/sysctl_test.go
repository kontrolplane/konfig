package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The drop-in is what survives the reboot, so what it holds is the whole point
// of `persist` and is tested directly rather than through a kernel.

// TestSysctlDropInRendersTheDeclaredParameter checks the rendered drop-in,
// including the marker that tells an operator who finds the file that editing
// it is pointless - the same contract pkgrepo's files carry.
func TestSysctlDropInRendersTheDeclaredParameter(t *testing.T) {

	got := sysctlDropIn(types.Sysctl{Name: "net.ipv4.ip_forward", Value: "1", Persist: true})

	if !strings.Contains(got, "net.ipv4.ip_forward = 1\n") {
		t.Errorf("drop-in does not set the parameter:\n%s", got)
	}
	if !strings.HasPrefix(got, managedByKonfig) {
		t.Errorf("drop-in is not marked as managed:\n%s", got)
	}
}

// sysctl reads "net/ipv4/ip_forward" and "net.ipv4.ip_forward" as one parameter.
// Two drop-ins for one parameter is two files that can disagree, and the one that
// wins is decided by lexical order rather than by the document.
func TestBothSpellingsOfAKeyShareOneDropIn(t *testing.T) {

	slashes := sysctlDropInPath("net/ipv4/ip_forward")
	dots := sysctlDropInPath("net.ipv4.ip_forward")

	if slashes != dots {
		t.Errorf("the two spellings of one parameter render two files:\n  %s\n  %s", slashes, dots)
	}
	if !strings.HasSuffix(dots, "/90-konfig-net.ipv4.ip_forward.conf") {
		t.Errorf("unexpected drop-in path %q", dots)
	}
}

// The key becomes a filename, so a key that is not a key must be refused rather
// than rendered into a path.
func TestAKeyThatIsNotAParameterNameIsRefused(t *testing.T) {

	dir := t.TempDir()
	sysctlDropInDir = dir
	t.Cleanup(func() { sysctlDropInDir = "/etc/sysctl.d" })

	for _, key := range []string{"../../etc/passwd", "net.ipv4 ip_forward", "", "net;reboot"} {
		_, _, err := applySysctlResource(types.Sysctl{Name: key, Value: "1", Persist: true}, true, func(string, string, string) {})
		if err == nil {
			t.Errorf("key %q was accepted for persistence", key)
		}
	}

	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		t.Errorf("a refused key still wrote %d file(s)", len(entries))
	}
}

// A hand-edited drop-in is drift even when the running value is right, which is
// the half the drift check cannot see: it reads the same runtime value the
// resource wrote. Reading the parameter is stubbed out so the test asserts the
// file half on any host, including one where the parameter does not exist.
//
// Converged: the file holds what the resource declares. Somebody edited it:
// that is drift, and it is corrected.
func TestAHandEditedDropInIsDrift(t *testing.T) {

	dir := t.TempDir()
	sysctlDropInDir = dir
	t.Cleanup(func() { sysctlDropInDir = "/etc/sysctl.d" })

	sysctl := types.Sysctl{Name: "vm.swappiness", Value: "10", Persist: true}
	path := sysctlDropInPath(sysctl.Name)

	if err := os.WriteFile(path, []byte(sysctlDropIn(sysctl)), 0o644); err != nil {
		t.Fatal(err)
	}
	changed, err := convergeSysctlDropIn(sysctl, false)
	if err != nil {
		t.Fatal(err)
	}
	if changed {
		t.Error("a drop-in that already matches reported a change")
	}

	if err := os.WriteFile(path, []byte("vm.swappiness = 60\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	changed, err = convergeSysctlDropIn(sysctl, false)
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Error("a hand-edited drop-in was not reported as drift")
	}
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != sysctlDropIn(sysctl) {
		t.Errorf("the drop-in was not corrected:\n%s", content)
	}
}

// A dry run must report the drop-in it would write and write nothing.
func TestPersistDryRunWritesNothing(t *testing.T) {

	dir := t.TempDir()
	sysctlDropInDir = dir
	t.Cleanup(func() { sysctlDropInDir = "/etc/sysctl.d" })

	sysctl := types.Sysctl{Name: "vm.swappiness", Value: "10", Persist: true}

	changed, err := convergeSysctlDropIn(sysctl, true)
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Error("a missing drop-in was not reported as a change on a dry run")
	}
	if _, err := os.Stat(sysctlDropInPath(sysctl.Name)); !os.IsNotExist(err) {
		t.Error("a dry run wrote the drop-in")
	}
}

// A resource that does not ask to persist must not gain a file: the default is
// what every existing document means.
//
// test mode, so nothing runs `sysctl -w` on the machine running the tests.
func TestWithoutPersistNoFileIsWritten(t *testing.T) {

	dir := t.TempDir()
	sysctlDropInDir = dir
	t.Cleanup(func() { sysctlDropInDir = "/etc/sysctl.d" })

	if _, _, err := applySysctlResource(types.Sysctl{Name: "vm.swappiness", Value: "10"}, true, func(string, string, string) {}); err != nil {
		t.Fatal(err)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Errorf("a runtime-only sysctl wrote %d file(s) under %s", len(entries), filepath.Base(dir))
	}
}

// The message has to distinguish the three cases, because "changed" cannot tell
// an operator whether the value moved, the file moved, or both.
func TestSysctlMessageNamesWhichHalvesMoved(t *testing.T) {

	cases := []struct {
		set, persisted, test bool
		want                 string
	}{
		{set: true, want: ""},
		{set: true, test: true, want: "would set"},
		{set: true, persisted: true, want: "set and persisted"},
		{set: true, persisted: true, test: true, want: "would set and persist"},
		{persisted: true, want: "persisted"},
		{persisted: true, test: true, want: "would persist"},
	}

	for _, c := range cases {
		if got := sysctlMessage(c.set, c.persisted, c.test); got != c.want {
			t.Errorf("sysctlMessage(set=%v, persisted=%v, test=%v) = %q, want %q", c.set, c.persisted, c.test, got, c.want)
		}
	}
}

// The change list is what the console renders, so a persisted parameter has to
// record the file it wrote and not only that something happened.
func TestPersistRecordsTheDropInItWrote(t *testing.T) {

	dir := t.TempDir()
	sysctlDropInDir = dir
	t.Cleanup(func() { sysctlDropInDir = "/etc/sysctl.d" })

	sysctl := types.Sysctl{Name: "vm.swappiness", Value: "10", Persist: true}

	recorded := map[string]string{}
	if _, _, err := applySysctlResource(sysctl, true, func(field, _, to string) { recorded[field] = to }); err != nil {
		t.Fatal(err)
	}

	if recorded["persisted"] != sysctlDropInPath(sysctl.Name) {
		t.Errorf("persisted change = %q, want the drop-in path", recorded["persisted"])
	}
}
