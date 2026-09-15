package agent

import (
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The table on a real host, near enough: a root filesystem by UUID, swap, an EFI
// partition, a comment, and a blank line. None of it is konfig's, and all of it
// has to still be there afterwards.
const existingFstab = `# /etc/fstab: static file system information.
UUID=1111-2222 / ext4 errors=remount-ro 0 1
UUID=3333-4444 /boot/efi vfat umask=0077 0 1
/dev/sda3 none swap sw 0 0

# a disk somebody commented out rather than deleting
#/dev/sdc1 /mnt/data ext4 defaults 0 2
`

func TestPersistingAMountKeepsEveryOtherLine(t *testing.T) {

	mount := types.Mount{Name: "/srv/data", Device: "/dev/sdb1", FsType: "ext4", Options: "noatime", Persist: true}

	updated, changed := reconcileFstab(existingFstab, mount, "mounted")

	if !changed {
		t.Fatal("adding an absent entry reported no change")
	}
	for _, line := range strings.Split(strings.TrimSuffix(existingFstab, "\n"), "\n") {
		if !strings.Contains(updated, line) {
			t.Errorf("the rewrite lost a line that was not konfig's:\n  %s\n\nresult:\n%s", line, updated)
		}
	}
	if !strings.Contains(updated, "/dev/sdb1 /srv/data ext4 noatime 0 0\n") {
		t.Errorf("the declared entry is missing:\n%s", updated)
	}
	if !strings.HasSuffix(updated, "\n") {
		t.Error("the table does not end in a newline")
	}
}

// The point of the whole item: a second converge must find its own entry rather
// than append another one, or a fleet ends up with a table that grows on every
// run and a mount point declared four times.
func TestPersistingIsIdempotent(t *testing.T) {

	mount := types.Mount{Name: "/srv/data", Device: "/dev/sdb1", FsType: "ext4", Persist: true}

	once, _ := reconcileFstab(existingFstab, mount, "mounted")
	twice, changed := reconcileFstab(once, mount, "mounted")

	if changed {
		t.Error("a table that already holds the entry reported a change")
	}
	if once != twice {
		t.Errorf("the second converge rewrote the table:\n%s\n---\n%s", once, twice)
	}
}

// A commented-out mount is somebody's note. Rewriting it would both lose the note
// and leave the resource unable to find its entry next time.
func TestACommentedEntryIsNotTheResourcesLine(t *testing.T) {

	mount := types.Mount{Name: "/mnt/data", Device: "/dev/sdd1", FsType: "xfs", Persist: true}

	updated, changed := reconcileFstab(existingFstab, mount, "mounted")

	if !changed {
		t.Fatal("the declared entry was not added")
	}
	if !strings.Contains(updated, "#/dev/sdc1 /mnt/data ext4 defaults 0 2") {
		t.Errorf("the commented entry was rewritten:\n%s", updated)
	}
	if !strings.Contains(updated, "/dev/sdd1 /mnt/data xfs defaults 0 0") {
		t.Errorf("the declared entry is missing:\n%s", updated)
	}
}

// Changing the device or the options of a declared mount rewrites its line in
// place, rather than leaving the old line to win by file order.
func TestChangingAMountRewritesItsOwnLine(t *testing.T) {

	before := "/dev/sdb1 /srv/data ext4 defaults 0 0\nUUID=1111 / ext4 defaults 0 1\n"
	mount := types.Mount{Name: "/srv/data", Device: "/dev/sdb2", FsType: "ext4", Options: "noatime", Persist: true}

	updated, changed := reconcileFstab(before, mount, "mounted")

	if !changed {
		t.Fatal("a changed device reported no change")
	}
	want := "/dev/sdb2 /srv/data ext4 noatime 0 0\nUUID=1111 / ext4 defaults 0 1\n"
	if updated != want {
		t.Errorf("the entry was not rewritten in place:\ngot:\n%s\nwant:\n%s", updated, want)
	}
}

// Two entries for one mount point resolve by file order rather than by anything a
// document said, so the resource collapses them onto the one it declares.
func TestADuplicateEntryIsCollapsed(t *testing.T) {

	before := "/dev/sdb1 /srv/data ext4 defaults 0 0\n/dev/sdz9 /srv/data ext4 ro 0 0\n"
	mount := types.Mount{Name: "/srv/data", Device: "/dev/sdb1", FsType: "ext4", Persist: true}

	updated, changed := reconcileFstab(before, mount, "mounted")

	if !changed {
		t.Fatal("a duplicated mount point reported no change")
	}
	if strings.Count(updated, "/srv/data") != 1 {
		t.Errorf("the duplicate survived:\n%s", updated)
	}
}

// `ensure = "unmounted"` with persistence means the filesystem stays gone across
// a reboot too, which is the mirror of the same bug.
//
// And again: an entry that is already gone is not a change, and no file is
// created for a mount that was never in the table.
func TestUnmountedRemovesTheEntry(t *testing.T) {

	before := "UUID=1111 / ext4 defaults 0 1\n/dev/sdb1 /srv/data ext4 defaults 0 0\n"
	mount := types.Mount{Name: "/srv/data", Persist: true, Ensure: "unmounted"}

	updated, changed := reconcileFstab(before, mount, "unmounted")

	if !changed {
		t.Fatal("removing a present entry reported no change")
	}
	if updated != "UUID=1111 / ext4 defaults 0 1\n" {
		t.Errorf("unexpected table:\n%q", updated)
	}

	if _, changed := reconcileFstab(updated, mount, "unmounted"); changed {
		t.Error("an already-absent entry reported a change")
	}
	if _, changed := reconcileFstab("", mount, "unmounted"); changed {
		t.Error("an absent table reported a change for an absent entry")
	}
}

// mount escapes whitespace in a path as an octal sequence because fstab's fields
// are whitespace-separated. Reading the table any other way would have the
// resource fail to recognise its own entry and append a duplicate every converge.
func TestAMountPointWithASpaceRoundTrips(t *testing.T) {

	mount := types.Mount{Name: "/mnt/my disk", Device: "/dev/sdb1", FsType: "ext4", Persist: true}

	first, changed := reconcileFstab("", mount, "mounted")
	if !changed {
		t.Fatal("the entry was not added")
	}
	if !strings.Contains(first, `/mnt/my\040disk`) {
		t.Errorf("the space was not escaped:\n%s", first)
	}
	if _, changed := reconcileFstab(first, mount, "mounted"); changed {
		t.Errorf("the escaped entry was not recognised on the second converge:\n%s", first)
	}
}

// "/srv/data/" and "/srv/data" are one mount point. Two entries for it would be
// two lines that disagree, resolved by file order.
func TestATrailingSlashIsTheSameMountPoint(t *testing.T) {

	before := "/dev/sdb1 /srv/data ext4 defaults 0 0\n"
	mount := types.Mount{Name: "/srv/data/", Device: "/dev/sdb1", FsType: "ext4", Persist: true}

	if updated, changed := reconcileFstab(before, mount, "mounted"); changed {
		t.Errorf("a trailing slash was read as a different mount point:\n%s", updated)
	}
}

// A table with no trailing newline must not report a change purely for gaining
// one, and an appended entry must still land on its own line.
//
// Nothing to do, and nothing reported: the missing newline is not this
// resource's business.
func TestATableWithNoTrailingNewline(t *testing.T) {

	mount := types.Mount{Name: "/srv/data", Device: "/dev/sdb1", FsType: "ext4", Persist: true}

	updated, changed := reconcileFstab("UUID=1111 / ext4 defaults 0 1", mount, "mounted")
	if !changed {
		t.Fatal("the entry was not added")
	}
	if updated != "UUID=1111 / ext4 defaults 0 1\n/dev/sdb1 /srv/data ext4 defaults 0 0\n" {
		t.Errorf("unexpected table:\n%q", updated)
	}

	present := "/dev/sdb1 /srv/data ext4 defaults 0 0"
	if _, changed := reconcileFstab(present, mount, "mounted"); changed {
		t.Error("a table with no trailing newline reported a change for its own entry")
	}
}

// An undeclared type and options still have to render something fstab accepts:
// the fields are positional and cannot be empty.
func TestUndeclaredFieldsRenderFstabsOwnDefaults(t *testing.T) {

	line := fstabLine(types.Mount{Name: "/srv/data", Device: "/dev/sdb1"})

	if line != "/dev/sdb1 /srv/data auto defaults 0 0" {
		t.Errorf("unexpected line %q", line)
	}
}

// The end-to-end half: the applier reads and writes a real file, so the mode of a
// table konfig did not create is carried onto the new inode rather than replaced.
func TestConvergingFstabPreservesItsMode(t *testing.T) {

	dir := t.TempDir()
	path := dir + "/fstab"
	fstabPath = path
	t.Cleanup(func() { fstabPath = "/etc/fstab" })

	if err := os.WriteFile(path, []byte(existingFstab), 0o600); err != nil {
		t.Fatal(err)
	}

	mount := types.Mount{Name: "/srv/data", Device: "/dev/sdb1", FsType: "ext4", Persist: true}
	changed, err := convergeFstabEntry(mount, "mounted", false)
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Fatal("the entry was not written")
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("the table's mode became %04o; konfig does not own it", info.Mode().Perm())
	}

	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(content), "/dev/sdb1 /srv/data ext4 defaults 0 0") {
		t.Errorf("the entry is not in the table:\n%s", content)
	}
}

// A dry run must report the entry it would write and write nothing at all.
func TestFstabDryRunWritesNothing(t *testing.T) {

	dir := t.TempDir()
	fstabPath = dir + "/fstab"
	t.Cleanup(func() { fstabPath = "/etc/fstab" })

	mount := types.Mount{Name: "/srv/data", Device: "/dev/sdb1", FsType: "ext4", Persist: true}

	changed, err := convergeFstabEntry(mount, "mounted", true)
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Error("a missing entry was not reported as a change on a dry run")
	}
	if _, err := os.Stat(fstabPath); !os.IsNotExist(err) {
		t.Error("a dry run wrote the table")
	}
}

// A mount that does not ask to persist must not touch the table: the default is
// what every existing document means.
//
// test mode, so nothing runs `mount` on the machine running the tests.
func TestWithoutPersistFstabIsUntouched(t *testing.T) {

	dir := t.TempDir()
	fstabPath = dir + "/fstab"
	t.Cleanup(func() { fstabPath = "/etc/fstab" })

	if _, _, err := applyMountResource(
		types.Mount{Name: "/srv/data", Device: "/dev/sdb1", FsType: "ext4"},
		true, func(string, string, string) {},
	); err != nil {
		t.Fatal(err)
	}

	if _, err := os.Stat(fstabPath); !os.IsNotExist(err) {
		t.Error("a runtime-only mount wrote the table")
	}
}

func TestMountMessageNamesWhichHalvesMoved(t *testing.T) {

	cases := []struct {
		ensure                        string
		runtimeChanged, persisted, ok bool
		test                          bool
		want                          string
	}{
		{ensure: "mounted", runtimeChanged: true, want: ""},
		{ensure: "mounted", runtimeChanged: true, test: true, want: "would mount"},
		{ensure: "mounted", runtimeChanged: true, persisted: true, want: "mounted, wrote the fstab entry"},
		{ensure: "mounted", runtimeChanged: true, persisted: true, test: true, want: "would mount and write the fstab entry"},
		{ensure: "mounted", persisted: true, want: "wrote the fstab entry"},
		{ensure: "mounted", persisted: true, test: true, want: "would write the fstab entry"},
		{ensure: "unmounted", runtimeChanged: true, persisted: true, want: "unmounted, removed the fstab entry"},
		{ensure: "unmounted", persisted: true, test: true, want: "would remove the fstab entry"},
	}

	for _, c := range cases {
		got := mountMessage(c.ensure, c.runtimeChanged, c.persisted, c.test)
		if got != c.want {
			t.Errorf("mountMessage(%q, runtime=%v, persisted=%v, test=%v) = %q, want %q",
				c.ensure, c.runtimeChanged, c.persisted, c.test, got, c.want)
		}
	}
}

// A mount point is the resource's identity here, and an empty one would have the
// applier probe "" and write an entry with a blank field.
func TestAMountWithNoMountPointIsRefused(t *testing.T) {

	if _, _, err := applyMountResource(types.Mount{Device: "/dev/sdb1"}, true, func(string, string, string) {}); err == nil {
		t.Error("a mount with no mount point was accepted")
	}
}

// The half that landed must not be thrown away with the half that did not.
//
// runState discards a resource's changed flag and its message whenever the
// error is non-nil, which is right for a resource that did nothing and wrong
// for one that did half. So `failed (mount -t ext4 /dev/sdb /data: exit status
// 32)` was the whole story, with nothing saying the fstab entry had already
// been written and the host would try to mount it at next boot - the dangerous
// half was the invisible one.
func TestAPartiallyAppliedMountSaysWhatSurvives(t *testing.T) {

	underlying := errors.New("exit status 32")

	partial := withFstabWarning("/data", true, underlying, "this host will try to mount it at next boot")
	for _, want := range []string{
		`mount resource "/data"`,
		"exit status 32",
		"fstab entry was already written",
		"try to mount it at next boot",
	} {
		if !strings.Contains(partial.Error(), want) {
			t.Errorf("the message does not say %q:\n  %v", want, partial)
		}
	}

	// A resource that wrote nothing must not claim it did - a warning about a
	// reboot that will not happen sends an operator looking for a file that is
	// not there.
	clean := withFstabWarning("/data", false, underlying, "this host will try to mount it at next boot")
	if strings.Contains(clean.Error(), "fstab") {
		t.Errorf("a mount that wrote no fstab entry warned about one:\n  %v", clean)
	}
	if !errors.Is(clean, underlying) {
		t.Errorf("the underlying error was not wrapped: %v", clean)
	}
}
