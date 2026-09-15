package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestApplyFile covers the ordinary file converge. A real converge reports the
// diff, not only a dry run: "what changed on this host" is the question a
// converge report exists to answer, and it used to be answerable only in
// advance.
func TestApplyFile(t *testing.T) {

	path := filepath.Join(t.TempDir(), "nested", "motd")
	payload := map[string]interface{}{
		"path":    path,
		"content": "welcome\n",
		"mode":    "0600",
	}

	result, err := applyFile(payload)
	if err != nil {
		t.Fatalf("first apply failed: %v", err)
	}
	if !strings.HasPrefix(result, "changed") {
		t.Errorf("first apply = %q, want it to lead with changed", result)
	}

	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading applied file failed: %v", err)
	}
	if string(content) != "welcome\n" {
		t.Errorf("content = %q, want %q", content, "welcome\n")
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat failed: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, want 0600", info.Mode().Perm())
	}

	result, err = applyFile(payload)
	if err != nil {
		t.Fatalf("second apply failed: %v", err)
	}
	if result != "unchanged" {
		t.Errorf("second apply = %q, want unchanged", result)
	}

	payload["content"] = "drifted\n"
	result, err = applyFile(payload)
	if err != nil {
		t.Fatalf("third apply failed: %v", err)
	}
	if !strings.HasPrefix(result, "changed") {
		t.Errorf("apply after drift = %q, want it to lead with changed", result)
	}
	if !strings.Contains(result, "-welcome") || !strings.Contains(result, "+drifted") {
		t.Errorf("apply after drift should carry the diff:\n%s", result)
	}
}

func TestApplyDirectory(t *testing.T) {

	path := filepath.Join(t.TempDir(), "srv", "data")
	file := types.File{Name: "data", Path: path, Ensure: "directory", Mode: "0750"}

	changed, _, err := applyFileResource(file, false, noChanges)
	if err != nil {
		t.Fatalf("first apply failed: %v", err)
	}
	if !changed {
		t.Error("first apply changed=false, want true")
	}
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		t.Fatalf("directory not created: %v", err)
	}
	if info.Mode().Perm() != 0o750 {
		t.Errorf("mode = %v, want 0750", info.Mode().Perm())
	}

	changed, _, err = applyFileResource(file, false, noChanges)
	if err != nil {
		t.Fatalf("second apply failed: %v", err)
	}
	if changed {
		t.Error("second apply changed=true, want false (idempotent)")
	}
}

func TestApplySymlink(t *testing.T) {

	dir := t.TempDir()
	link := filepath.Join(dir, "link")
	target := filepath.Join(dir, "target")
	file := types.File{Name: "link", Path: link, Ensure: "symlink", Content: target}

	changed, _, err := applyFileResource(file, false, noChanges)
	if err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	if !changed {
		t.Error("apply changed=false, want true")
	}
	got, err := os.Readlink(link)
	if err != nil || got != target {
		t.Errorf("readlink = %q (%v), want %q", got, err, target)
	}

	changed, _, err = applyFileResource(file, false, noChanges)
	if err != nil {
		t.Fatalf("second apply failed: %v", err)
	}
	if changed {
		t.Error("second apply changed=true, want false (idempotent)")
	}
}

func TestApplyAbsent(t *testing.T) {

	path := filepath.Join(t.TempDir(), "gone")
	if err := os.WriteFile(path, []byte("x"), 0o644); err != nil {
		t.Fatalf("fixture failed: %v", err)
	}

	file := types.File{Name: "gone", Path: path, Ensure: "absent"}

	changed, _, err := applyFileResource(file, false, noChanges)
	if err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	if !changed {
		t.Error("apply changed=false, want true")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("file still exists: %v", err)
	}

	changed, _, err = applyFileResource(file, false, noChanges)
	if err != nil {
		t.Fatalf("second apply failed: %v", err)
	}
	if changed {
		t.Error("second apply changed=true, want false (idempotent)")
	}
}

func TestReadFile(t *testing.T) {

	path := filepath.Join(t.TempDir(), "motd")
	if err := os.WriteFile(path, []byte("hello\n"), 0o644); err != nil {
		t.Fatalf("writing fixture failed: %v", err)
	}

	content, err := readFile(map[string]interface{}{"path": path})
	if err != nil {
		t.Fatalf("readFile failed: %v", err)
	}
	if content != "hello\n" {
		t.Errorf("content = %q, want %q", content, "hello\n")
	}

	if _, err := readFile(map[string]interface{}{}); err == nil {
		t.Error("readFile with no path = nil error, want error")
	}

	if _, err := readFile(map[string]interface{}{"path": filepath.Join(t.TempDir(), "absent")}); err == nil {
		t.Error("readFile of missing file = nil error, want error")
	}
}

// TestTighteningModeNeverWidensContent is the disclosure regression. Writing with
// os.WriteFile applied the mode only when it *created* the file, so tightening an
// existing 0644 path to 0600 wrote the new content at 0644 and narrowed it
// afterwards. The write goes through a temp file now, so the content is never
// reachable under the old mode: what this can assert after the fact is that the
// destination ends at the declared mode, that the content is the new one, and that
// no temp file is left behind.
func TestTighteningModeNeverWidensContent(t *testing.T) {

	directory := t.TempDir()
	path := filepath.Join(directory, "secret.conf")
	if err := os.WriteFile(path, []byte("old\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	changed, _, err := applyFileResource(types.File{
		Name:    "secret",
		Path:    path,
		Content: "token = hunter2\n",
		Mode:    "0600",
	}, false, noChanges)
	if err != nil {
		t.Fatalf("converge: %v", err)
	}
	if !changed {
		t.Error("changed = false, want a change: both content and mode moved")
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %o, want 600", info.Mode().Perm())
	}
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != "token = hunter2\n" {
		t.Errorf("content = %q, want the new content", content)
	}
	assertNoTemporaryFiles(t, directory)
}

// A mode that drifted on a file whose content is already correct still converges:
// this is the same syscall order, from the other direction.
//
// And a second converge is a no-op, so the rename path cannot report a
// change forever.
func TestModeOnlyChangeConverges(t *testing.T) {

	directory := t.TempDir()
	path := filepath.Join(directory, "app.conf")
	if err := os.WriteFile(path, []byte("same\n"), 0o666); err != nil {
		t.Fatal(err)
	}

	changed, _, err := applyFileResource(types.File{Name: "app", Path: path, Content: "same\n", Mode: "0640"}, false, noChanges)
	if err != nil {
		t.Fatalf("converge: %v", err)
	}
	if !changed {
		t.Error("changed = false, want the mode drift to be corrected")
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o640 {
		t.Errorf("mode = %o, want 640", info.Mode().Perm())
	}

	changed, _, err = applyFileResource(types.File{Name: "app", Path: path, Content: "same\n", Mode: "0640"}, false, noChanges)
	if err != nil {
		t.Fatalf("second converge: %v", err)
	}
	if changed {
		t.Error("changed = true on an already-converged file")
	}
	assertNoTemporaryFiles(t, directory)
}

// A write that cannot complete must leave the destination as it was, which is the
// other half of atomicity: an unwritable directory fails before the rename, so the
// original file is still the original file.
//
// Readable and traversable, but not writable: the temp file cannot be
// created.
func TestFailedWriteLeavesTheOriginal(t *testing.T) {

	if os.Geteuid() == 0 {
		t.Skip("root ignores the directory mode this test relies on")
	}

	directory := t.TempDir()
	path := filepath.Join(directory, "keep.conf")
	if err := os.WriteFile(path, []byte("original\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(directory, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(directory, 0o700) })

	_, _, err := applyFileResource(types.File{Name: "keep", Path: path, Content: "replacement\n", Mode: "0644"}, false, noChanges)
	if err == nil {
		t.Fatal("converge succeeded, want the unwritable directory to fail the resource")
	}

	content, readErr := os.ReadFile(path)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if string(content) != "original\n" {
		t.Errorf("content = %q, want the original to survive a failed write", content)
	}
}

// TestRecurseDoesNotFollowSymlinks is the privilege-escalation regression. The
// walk used os.Chmod and os.Chown, which follow a link, so anyone able to create
// one inside a recursed tree could have konfig chmod any file on the host as root.
// The tree holds a symlink to a file outside it, which must be left alone, and
// a real file inside it, to prove the walk still does its job. The hazard is
// real on this platform rather than theoretical: os.Chmod, which the walk used
// to call on every entry, changes the target's mode.
func TestRecurseDoesNotFollowSymlinks(t *testing.T) {

	root := t.TempDir()
	tree := filepath.Join(root, "tree")
	if err := os.MkdirAll(tree, 0o755); err != nil {
		t.Fatal(err)
	}

	outside := filepath.Join(root, "shadow")
	if err := os.WriteFile(outside, []byte("root:!:x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(tree, "innocent")); err != nil {
		t.Fatal(err)
	}
	inside := filepath.Join(tree, "real.conf")
	if err := os.WriteFile(inside, []byte("x\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, _, err := applyFileResource(types.File{
		Name:    "tree",
		Path:    tree,
		Ensure:  "directory",
		Mode:    "0755",
		Recurse: true,
	}, false, noChanges); err != nil {
		t.Fatalf("converge: %v", err)
	}

	target, err := os.Stat(outside)
	if err != nil {
		t.Fatal(err)
	}
	if target.Mode().Perm() != 0o600 {
		t.Errorf("the symlink's target is now %o, want 600: the walk followed the link", target.Mode().Perm())
	}

	if err := os.Chmod(filepath.Join(tree, "innocent"), 0o755); err != nil {
		t.Fatal(err)
	}
	followed, err := os.Stat(outside)
	if err != nil {
		t.Fatal(err)
	}
	if followed.Mode().Perm() != 0o755 {
		t.Skip("os.Chmod does not follow symlinks here, so this platform never had the escalation")
	}

	real, err := os.Stat(inside)
	if err != nil {
		t.Fatal(err)
	}
	// The declared 0755 is a directory mode, so a regular file in the tree
	// converges to it without the execute bits.
	if real.Mode().Perm() != 0o644 {
		t.Errorf("a real file in the tree is %o, want 644: the walk skipped too much", real.Mode().Perm())
	}
}

// ownershipToApply decides what a new inode inherits. Without it, a file written
// through a temp file would silently change owner to whoever the agent runs as.
//
// Nothing declared, file exists: carry the ids it already has. Nothing
// declared and no file yet: nothing to carry, so chown is skipped.
func TestOwnershipToApply(t *testing.T) {

	directory := t.TempDir()
	path := filepath.Join(directory, "owned.conf")
	if err := os.WriteFile(path, []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	uid, gid, err := ownershipToApply(path, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if uid != os.Getuid() || gid != os.Getgid() {
		t.Errorf("ownershipToApply = (%d, %d), want the file's current (%d, %d)", uid, gid, os.Getuid(), os.Getgid())
	}

	uid, gid, err = ownershipToApply(filepath.Join(directory, "absent.conf"), "", "")
	if err != nil {
		t.Fatal(err)
	}
	if uid != -1 || gid != -1 {
		t.Errorf("ownershipToApply on a missing path = (%d, %d), want (-1, -1)", uid, gid)
	}
}

// No .konfig-* file may survive a converge, successful or not.
func assertNoTemporaryFiles(t *testing.T, directory string) {
	t.Helper()

	entries, err := os.ReadDir(directory)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".konfig-") {
			t.Errorf("temporary file left behind: %s", entry.Name())
		}
	}
}

// noChanges discards the change records an applier makes, for tests that are
// about what it did to the filesystem rather than what it reported.
func noChanges(string, string, string) {}

// The recursive `file` used to be wrong in both directions at once, and both are
// regressions worth pinning: a dry run said "would change" for any recursed tree
// however clean it was, and a real converge said "unchanged" while it quietly
// corrected every entry beneath a top-level directory that happened to match.
// The first made the report cry wolf; the second made a `watch` on the tree miss
// the drift it exists to react to.

// tree builds a directory already converged for the declared mode, so the
// resource has nothing to do unless the test dirties something.
//
// Directories hold mode and files hold it with the execute bits cleared, which
// is what the resource converges to: the declared mode is a directory mode, and
// handing it to a regular file verbatim either makes every config file
// executable or - for the natural `0644` - strips the search bit off every
// subdirectory and wedges the walk permanently.
//
// WriteFile and MkdirAll are both masked by the umask, so the modes are set
// explicitly rather than requested.
func tree(t *testing.T, mode os.FileMode) string {

	t.Helper()

	root := filepath.Join(t.TempDir(), "tree")
	if err := os.MkdirAll(filepath.Join(root, "sub"), mode); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"one.conf", "sub/two.conf"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("x\n"), mode); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{".", "sub"} {
		if err := os.Chmod(filepath.Join(root, name), mode); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"one.conf", "sub/two.conf"} {
		if err := os.Chmod(filepath.Join(root, name), mode&^0o111); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

// A directory mode with no search bit is refused, not applied.
//
// `mode = "0644"` is the natural spelling for a tree of config files, and it is
// a file mode. Applied to a directory it removed the bit that makes the
// directory walkable, and on a recursed tree that was unrecoverable: konfig
// chmod'd the subdirectory, the next walk could not descend into it, and the
// resource failed on every converge from then on - the only permanently
// non-converging path in the agent, needing a manual chmod to escape, and
// blocking everything with a require on it meanwhile.
func TestADirectoryModeWithNoSearchBitIsRefused(t *testing.T) {

	root := tree(t, 0o755)

	resource := types.File{Name: "tree", Path: root, Ensure: "directory", Mode: "0644", Recurse: true}

	_, _, err := applyFileResource(resource, false, noChanges)
	if err == nil {
		t.Fatal("a directory mode of 0644 was accepted; it makes the tree unwalkable and the resource unrecoverable")
	}
	if !strings.Contains(err.Error(), "0755") {
		t.Errorf("error %q does not name the mode that would work", err)
	}

	// Refused means refused: nothing on the host moved, so a document fixed by
	// its author converges normally rather than onto a tree konfig has already
	// damaged.
	info, statErr := os.Stat(filepath.Join(root, "sub"))
	if statErr != nil {
		t.Fatal(statErr)
	}
	if got := info.Mode().Perm(); got != 0o755 {
		t.Errorf("sub mode = %04o, want 0755 untouched", got)
	}
}

// A workable directory mode converges the tree and settles, with directories
// keeping the search bit and files not getting it.
func TestARecursedTreeSeparatesDirectoryAndFileModes(t *testing.T) {

	root := tree(t, 0o700)

	resource := types.File{Name: "tree", Path: root, Ensure: "directory", Mode: "0755", Recurse: true}

	for pass := 1; pass <= 3; pass++ {
		changed, message, err := applyFileResource(resource, false, noChanges)
		if err != nil {
			t.Fatalf("pass %d: %v", pass, err)
		}
		if pass > 1 && changed {
			t.Errorf("pass %d: %q, want a converged tree to settle", pass, message)
		}
	}

	for name, want := range map[string]os.FileMode{
		"sub":          0o755,
		"one.conf":     0o644,
		"sub/two.conf": 0o644,
	} {
		info, err := os.Stat(filepath.Join(root, name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := info.Mode().Perm(); got != want {
			t.Errorf("%s mode = %04o, want %04o", name, got, want)
		}
	}
}

// And the other direction: a traversable tree must not make its files
// executable, which converged silently and so was never noticed.
func TestARecursedTreeDoesNotMakeItsFilesExecutable(t *testing.T) {

	root := tree(t, 0o700)

	resource := types.File{Name: "tree", Path: root, Ensure: "directory", Mode: "0750", Recurse: true}
	if _, _, err := applyFileResource(resource, false, noChanges); err != nil {
		t.Fatal(err)
	}

	info, err := os.Stat(filepath.Join(root, "one.conf"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm()&0o111 != 0 {
		t.Errorf("one.conf mode = %04o, want no execute bits: a directory mode is not a file mode", info.Mode().Perm())
	}
}

func recursedDirectory(path string) types.File {
	return types.File{Name: "tree", Path: path, Ensure: "directory", Mode: "0750", Recurse: true}
}

func TestACleanRecursedTreeIsUnchanged(t *testing.T) {

	root := tree(t, 0o750)

	for _, test := range []bool{false, true} {
		changed, message, err := applyFileResource(recursedDirectory(root), test, noChanges)
		if err != nil {
			t.Fatalf("test=%v: %v", test, err)
		}
		if changed {
			t.Errorf("test=%v: a clean tree reported changed (%q); any watch on it fires every converge", test, message)
		}
	}
}

// TestADirtyEntryIsReportedAndNamed checks a drifted entry inside a recursed
// tree is named relative to the tree, so the change list is readable and says
// which entry moved rather than only that one did. It also has to be actually
// corrected rather than only reported, which the second converge finding
// nothing proves.
func TestADirtyEntryIsReportedAndNamed(t *testing.T) {

	root := tree(t, 0o750)
	dirty := filepath.Join(root, "sub", "two.conf")
	if err := os.Chmod(dirty, 0o600); err != nil {
		t.Fatal(err)
	}

	changes := map[string]string{}
	changed, message, err := applyFileResource(recursedDirectory(root), false, func(field, _, to string) {
		changes[field] = to
	})
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Fatal("a corrected entry was reported as unchanged: a watch on the tree never fires")
	}
	if message != "corrected 1 entry under the tree" {
		t.Errorf("message = %q", message)
	}
	if _, named := changes[filepath.Join("sub", "two.conf")]; !named {
		t.Errorf("the drifted entry was not named in the changes: %v", changes)
	}
	info, err := os.Stat(dirty)
	if err != nil {
		t.Fatal(err)
	}
	// A regular file under a 0750 tree converges to 0640: the declared mode is
	// the directory mode, and files get it without the execute bits.
	if info.Mode().Perm() != 0o640 {
		t.Errorf("entry mode = %04o, want 0640", info.Mode().Perm())
	}

	changed, _, err = applyFileResource(recursedDirectory(root), false, noChanges)
	if err != nil {
		t.Fatal(err)
	}
	if changed {
		t.Error("the converge after the correction still reported a change")
	}
}

// A dry run has to name what it would touch and touch nothing.
func TestARecursedDryRunPreviewsWithoutWriting(t *testing.T) {

	root := tree(t, 0o750)
	dirty := filepath.Join(root, "one.conf")
	if err := os.Chmod(dirty, 0o600); err != nil {
		t.Fatal(err)
	}

	changed, message, err := applyFileResource(recursedDirectory(root), true, noChanges)
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Fatal("a dry run over a drifted tree reported no change")
	}
	if message != "would change 1 entry under the tree" {
		t.Errorf("message = %q", message)
	}

	info, err := os.Stat(dirty)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("a dry run corrected the entry: mode = %04o", info.Mode().Perm())
	}
}

// The top-level directory's own mode is a change, and it must not be counted as
// an entry under the tree: that would make every such converge read as one
// drifted entry that does not exist.
func TestTheTreeRootIsNotOneOfItsEntries(t *testing.T) {

	root := tree(t, 0o750)
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}

	changes := map[string]string{}
	changed, message, err := applyFileResource(recursedDirectory(root), false, func(field, from, to string) {
		changes[field] = from + "->" + to
	})
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Fatal("the directory's own mode was not reported")
	}
	if message != "" {
		t.Errorf("message = %q, want the root's move to be carried in the change list alone", message)
	}
	if changes["mode"] != "0700->0750" {
		t.Errorf("mode change = %q", changes["mode"])
	}
}

// A tree with more drifted entries than the report names must still count them
// all: the cap is on what is listed, not on what is true.
func TestTheEntryCountIsExactPastTheCap(t *testing.T) {

	root := tree(t, 0o750)
	for index := 0; index < maxRecordedEntries+5; index++ {
		path := filepath.Join(root, fmt.Sprintf("extra-%02d.conf", index))
		if err := os.WriteFile(path, []byte("x\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(path, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	named := 0
	_, message, err := applyFileResource(recursedDirectory(root), true, func(string, string, string) { named++ })
	if err != nil {
		t.Fatal(err)
	}
	want := fmt.Sprintf("would change %d entries under the tree", maxRecordedEntries+5)
	if message != want {
		t.Errorf("message = %q, want %q", message, want)
	}
	if named != maxRecordedEntries {
		t.Errorf("named %d entries, want the cap of %d", named, maxRecordedEntries)
	}
}

// A recursed directory that does not exist yet is created, and nothing about its
// (empty) contents is invented.
func TestARecursedDirectoryIsCreated(t *testing.T) {

	path := filepath.Join(t.TempDir(), "new", "tree")

	changed, message, err := applyFileResource(recursedDirectory(path), false, noChanges)
	if err != nil {
		t.Fatal(err)
	}
	if !changed || message != "" {
		t.Errorf("changed=%v message=%q, want a bare change", changed, message)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if !info.IsDir() || info.Mode().Perm() != 0o750 {
		t.Errorf("directory mode = %04o, isDir=%v", info.Mode().Perm(), info.IsDir())
	}

	if changed, _, err = applyFileResource(recursedDirectory(path), false, noChanges); err != nil || changed {
		t.Errorf("the converge after creation reported changed=%v err=%v", changed, err)
	}
}

// A symlink inside the tree is neither touched nor counted. It was already not
// touched; counting it would have every tree holding one report drift forever,
// since the walk can never make a link's mode match.
func TestASymlinkInTheTreeIsNotDrift(t *testing.T) {

	root := tree(t, 0o750)
	if err := os.Symlink(filepath.Join(root, "one.conf"), filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}

	changed, message, err := applyFileResource(recursedDirectory(root), false, noChanges)
	if err != nil {
		t.Fatal(err)
	}
	if changed {
		t.Errorf("a symlink in the tree was reported as drift (%q)", message)
	}
}

// Ownership drift is the half a test cannot arrange without root, so the
// comparison is tested directly. It reads the ids off the FileInfo the walk
// already holds, which is a syscall per entry saved and one fewer path lookup
// that could resolve somewhere else between the check and the chown.
func TestEntryOwnershipComparison(t *testing.T) {

	path := filepath.Join(t.TempDir(), "entry")
	if err := os.WriteFile(path, []byte("x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	uid, gid, err := fileOwnerIds(path)
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name     string
		uid, gid int
		want     bool
	}{
		{"nothing declared", -1, -1, false},
		{"already owned as declared", uid, gid, false},
		{"a declared owner it does not have", uid + 1, -1, true},
		{"a declared group it does not have", -1, gid + 1, true},
		{"only the group declared, and held", -1, gid, false},
	}

	for _, c := range cases {
		got, err := entryOwnershipWrong(info, c.uid, c.gid)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got != c.want {
			t.Errorf("%s: entryOwnershipWrong(uid=%d, gid=%d) = %v, want %v", c.name, c.uid, c.gid, got, c.want)
		}
	}
}

// BenchmarkNoOpRecurseConverge is the quick pillar applied to this fix. A clean
// recursed tree used to chmod and chown every entry on every converge - the walk
// ran whatever the state of the tree - and now it reads each entry and writes
// nothing. The number is the per-converge cost of a tree that has not moved,
// which on a fleet is paid every drift check.
func BenchmarkNoOpRecurseConverge(b *testing.B) {

	root := filepath.Join(b.TempDir(), "tree")
	if err := os.MkdirAll(root, 0o750); err != nil {
		b.Fatal(err)
	}
	for index := 0; index < 200; index++ {
		path := filepath.Join(root, fmt.Sprintf("f%03d", index))
		if err := os.WriteFile(path, []byte("managed\n"), 0o750); err != nil {
			b.Fatal(err)
		}
		if err := os.Chmod(path, 0o750); err != nil {
			b.Fatal(err)
		}
	}

	file := recursedDirectory(root)
	if changed, _, err := applyFileResource(file, false, noChanges); err != nil || changed {
		b.Fatalf("the tree is not clean before the benchmark: changed=%v err=%v", changed, err)
	}

	b.ResetTimer()
	for index := 0; index < b.N; index++ {
		applyFileResource(file, false, noChanges)
	}
}

// Correcting a mode must not rewrite the file.
//
// contentMatches folds the permission test into the content test, so a file
// whose bytes were already right but whose mode had drifted fell through to
// writeFileAtomically: a full rewrite through a temp file and a rename, which
// gives the destination a new inode. On a large file that is the whole file
// written to flip one bit; on any file it loses the xattrs, ACLs and SELinux
// label the atomic writer's own comment warns about, moves the mtime, and wakes
// every inotify watcher on the host for a change that did not happen.
//
// The inode is the assertion, because it is what the losses all follow from.
func TestAModeOnlyChangeDoesNotRewriteTheFile(t *testing.T) {

	path := filepath.Join(t.TempDir(), "large.conf")
	if err := os.WriteFile(path, []byte("same\n"), 0o666); err != nil {
		t.Fatal(err)
	}

	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}

	changed, _, err := applyFileResource(
		types.File{Name: "large", Path: path, Content: "same\n", Mode: "0640"}, false, noChanges)
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Fatal("changed = false, want the mode drift corrected")
	}

	after, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if after.Mode().Perm() != 0o640 {
		t.Errorf("mode = %04o, want 0640", after.Mode().Perm())
	}
	if !os.SameFile(before, after) {
		t.Error("the file was replaced by a new inode to change its mode; xattrs, ACLs and hardlinks do not survive that")
	}
	if !after.ModTime().Equal(before.ModTime()) {
		t.Error("mtime moved on a converge that did not touch the content")
	}
}

// One oversized file used to take away every other resource's diagnostic.
//
// diff.Unified is unbounded in its output - maxCells bounds the LCS table, and
// above it the renderer emits every line of both sides - and that string travels
// twice in a report, against a bus whose default payload ceiling is a megabyte.
// Past it the agent substitutes an error payload, so forty resources' verdicts
// and failure reasons were replaced by one line about the bus because of one
// file.
func TestAReportedDiffIsBounded(t *testing.T) {

	current := strings.Repeat("old line\n", 5000)
	wanted := strings.Repeat("new line\n", 5000)

	body := reportableDiff(current, wanted)

	lines := strings.Count(body, "\n") + 1
	if lines > maximumDiffLines+2 {
		t.Errorf("the diff was not bounded: %d lines", lines)
	}
	if !strings.Contains(body, "diff truncated") {
		t.Errorf("a truncated diff does not say it was truncated:\n%s", body)
	}
	// The count has to be there: "truncated" without a number says nothing
	// about whether one line was dropped or ten thousand.
	if !strings.Contains(body, "more differ") {
		t.Errorf("the truncation notice does not say how much was dropped:\n%s", body)
	}
}

// A small diff is not touched, so the bound is a ceiling rather than a policy.
func TestASmallDiffIsRenderedWhole(t *testing.T) {

	body := reportableDiff("alpha\nbeta\n", "alpha\ngamma\n")

	if !strings.Contains(body, "-beta") || !strings.Contains(body, "+gamma") {
		t.Errorf("a small diff was not rendered:\n%s", body)
	}
	if strings.Contains(body, "truncated") {
		t.Errorf("a two-line diff was truncated:\n%s", body)
	}
}

// Binary content rendered NULs and stray bytes straight into the report, which
// a terminal and a console both handle badly and neither makes readable.
func TestBinaryContentIsDescribedRatherThanDiffed(t *testing.T) {

	body := reportableDiff("\x00\x01\x02\xff", "\x00\x01\x02\xfe\xfd")

	if strings.ContainsRune(body, 0) {
		t.Errorf("raw binary reached the report: %q", body)
	}
	if !strings.Contains(body, "binary content differs") {
		t.Errorf("the message does not say why there is no diff: %q", body)
	}
	// The sizes are the only useful thing left to say.
	if !strings.Contains(body, "4 bytes") || !strings.Contains(body, "5 declared") {
		t.Errorf("the message does not carry the sizes: %q", body)
	}

	// Identical binary content is still no change, not "differs".
	if got := reportableDiff("\x00\x01", "\x00\x01"); got != "" {
		t.Errorf("identical binary content reported a change: %q", got)
	}
}

// The ordering trap, which the document's natural shape walks straight into.
//
// buildNodes places files before groups and users, so "a user, and a file they
// own" fails on its first converge unless the author knew to write a requisite.
// `resolving owner "deploy": user: unknown user deploy` is accurate and says
// nothing about that.
func TestAMissingOwnerNamesTheRequisiteThatFixesIt(t *testing.T) {

	_, _, err := resolveOwnership("konfig-no-such-user", "")
	if err == nil {
		t.Skip("this host has a user by that name, which would be a surprise")
	}

	for _, want := range []string{
		`owner "konfig-no-such-user" does not exist`,
		"declare it as a user resource",
		`require = [user.konfig-no-such-user]`,
		"konfig converges files before users",
	} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("the message does not say %q:\n  %v", want, err)
		}
	}
}

func TestAMissingGroupNamesTheRequisiteThatFixesIt(t *testing.T) {

	_, _, err := resolveOwnership("", "konfig-no-such-group")
	if err == nil {
		t.Skip("this host has a group by that name, which would be a surprise")
	}

	if !strings.Contains(err.Error(), `require = [group.konfig-no-such-group]`) {
		t.Errorf("the message does not name the requisite:\n  %v", err)
	}
}

// A path under /etc on a host where the agent is not root is the most common
// first-deployment failure, and it surfaced as a permission error on a dotted
// temporary path the operator never declared - which reads as a konfig bug
// rather than as the permissions problem it is.
func TestAFailedWriteExplainsTheTemporaryFile(t *testing.T) {

	err := writeError("/etc/nginx/nginx.conf", "/etc/nginx", os.ErrPermission)

	for _, want := range []string{
		"cannot write /etc/nginx/nginx.conf",
		"permission denied",
		"temporary file in /etc/nginx",
		"needs root",
	} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("the message does not say %q:\n  %v", want, err)
		}
	}

	// A missing parent is a different mistake and gets a different sentence:
	// konfig does not create one, and saying so is the fix.
	missing := writeError("/opt/app/config.yaml", "/opt/app", os.ErrNotExist)
	if !strings.Contains(missing.Error(), `ensure = "directory"`) {
		t.Errorf("a missing parent directory does not name the fix:\n  %v", missing)
	}
}
