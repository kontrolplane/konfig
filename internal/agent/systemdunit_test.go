package agent

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The suffix rule is the one piece of guessing this resource does, so it is
// pinned in both directions: a bare name is a service, and a name that already
// names its type is left exactly as written. Getting it wrong would have konfig
// write "backup.timer.service", which systemd would never start.
func TestABareNameIsAService(t *testing.T) {

	cases := map[string]string{
		"myapp":             "myapp.service",
		"myapp.service":     "myapp.service",
		"backup.timer":      "backup.timer",
		"app.socket":        "app.socket",
		"multi-user.target": "multi-user.target",
		"srv-data.mount":    "srv-data.mount",
		// A dot that is part of the name rather than a type suffix: konfig must not
		// treat ".io" as a unit type and leave the unit unstartable.
		"registry.io": "registry.io.service",
	}

	for name, want := range cases {
		if got := (types.SystemdUnit{Name: name}).UnitName(); got != want {
			t.Errorf("%q resolved to %q, want %q", name, got, want)
		}
	}
}

// The default path is /etc/systemd/system, which is where an operator's own units
// belong: /usr/lib is the package manager's, and writing there would have konfig
// fight the next package upgrade.
func TestTheDefaultUnitPathIsTheOperatorDirectory(t *testing.T) {

	if got := (types.SystemdUnit{Name: "myapp"}).UnitPath(); got != "/etc/systemd/system/myapp.service" {
		t.Errorf("default unit path is %q", got)
	}
	if got := (types.SystemdUnit{Name: "myapp", Path: "/run/systemd/system/myapp.service"}).UnitPath(); got != "/run/systemd/system/myapp.service" {
		t.Errorf("a declared path was not honoured: %q", got)
	}
}

// daemon_reload defaults to on. A changed unit systemd has not re-read is a host
// running something other than what its document says, with nothing reporting it,
// so opting out has to be a decision the document states.
func TestDaemonReloadDefaultsToOn(t *testing.T) {

	if !(types.SystemdUnit{Name: "myapp"}).Reloads() {
		t.Error("daemon-reload did not default to on")
	}
	off := false
	if (types.SystemdUnit{Name: "myapp", DaemonReload: &off}).Reloads() {
		t.Error("daemon_reload = false was ignored")
	}
}

// `systemctl is-enabled` exits non-zero for static and indirect units as well as
// disabled ones, so reading the exit code alone would have konfig run `systemctl
// enable` against a static unit on every converge, fail, and report a change that
// never happened. The word is what carries the meaning.
func TestStaticAndIndirectUnitsAreNotTreatedAsDisabled(t *testing.T) {

	// unitEnabled reads a real systemctl, so the classification it depends on is
	// exercised through the same word list here rather than by faking a process.
	enabled := map[string]bool{
		"enabled":         true,
		"enabled-runtime": true,
		"static":          true,
		"indirect":        true,
		"alias":           true,
		"generated":       true,
		"transient":       true,
		"disabled":        false,
		"masked":          false,
		"":                false,
		"not-found":       false,
	}

	for word, want := range enabled {
		if got := unitEnablementWord(word); got != want {
			t.Errorf("is-enabled %q classified as %v, want %v", word, got, want)
		}
	}
}

func TestUnitMessageReadsAsASequence(t *testing.T) {

	if got := unitMessage([]string{"written", "reloaded", "restarted"}, false); got != "written, reloaded, restarted" {
		t.Errorf("message is %q", got)
	}
	if got := unitMessage([]string{"written"}, true); got != "would be written" {
		t.Errorf("dry-run message is %q", got)
	}
	if got := unitMessage(nil, false); got != "" {
		t.Errorf("an empty action list produced %q", got)
	}
}
