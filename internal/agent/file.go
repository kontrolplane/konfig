package agent

import (
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"github.com/kontrolplane/konfig/pkg/diff"
	"github.com/kontrolplane/konfig/pkg/types"
)

const (
	defaultFileMode = "0644"
	defaultDirMode  = "0755"
)

// applyFile converges the file described by an ad-hoc task payload.
//
// The one-off `file` fleet function has no report to record into, so
// changes are discarded here rather than the applier needing to know the
// difference.
func applyFile(payload map[string]interface{}) (string, error) {

	path, ok := payload["path"].(string)
	if !ok || path == "" {
		return "", fmt.Errorf("file task is missing a path")
	}

	file := types.File{
		Name:    path,
		Path:    path,
		Content: stringField(payload, "content"),
		Mode:    stringField(payload, "mode"),
		Owner:   stringField(payload, "owner"),
		Group:   stringField(payload, "group"),
	}

	changed, message, err := applyFileResource(file, false, func(string, string, string) {})
	if err != nil {
		return "", err
	}
	if message != "" {
		return message, nil
	}
	return changedWord(changed), nil
}

// readFile returns the content of the file at the payload's path. It backs the
// `file` fleet function, which inspects a file's content across many agents; the
// declarative `file` resource is what writes.
func readFile(payload map[string]interface{}) (string, error) {

	path, ok := payload["path"].(string)
	if !ok || path == "" {
		return "", fmt.Errorf("file read task is missing a path")
	}

	content, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}

	return string(content), nil
}

// applyFileResource converges a file resource, dispatching on its ensure mode.
// changeRecorder notes one field a resource moved. The state runner passes the
// node's recorder in, so an applier reports changes without knowing anything
// about the report they end up in.
type changeRecorder func(field, from, to string)

// applyFileResource converges one file resource, pulling konfig:// content by
// hash from the controlplane first.
func applyFileResource(file types.File, test bool, record changeRecorder) (bool, string, error) {

	if file.Path == "" {
		return false, "", fmt.Errorf("file %q is missing a path", file.Name)
	}

	if err := resolveFileSource(&file); err != nil {
		return false, "", err
	}

	switch file.Ensure {
	case "", "file":
		return applyPlainFile(file, test, record)
	case "directory":
		return applyDirectory(file, test, record)
	case "symlink":
		return applySymlink(file, test)
	case "absent":
		return applyAbsent(file, test)
	default:
		return false, "", fmt.Errorf("file %q has invalid ensure %q", file.Name, file.Ensure)
	}
}

// applyPlainFile converges a regular file: it checks the current content, mode,
// and ownership first and only writes when they differ. In test mode it reports
// whether it would change without writing anything.
// applyPlainFile converges a file's content, mode and ownership.
//
// It reports **what** moved, not only that something did: a bare `changed` left
// an operator unable to tell a rewritten config from a mode correction, while
// the dry-run branch one level up was already producing a full diff. The changes
// it records are the fields, and the diff is the content - kept apart because a
// file's body can be a rendered secret and a change list is read in more places
// than a diff is.
// What moved is recorded field by field, before the write, so a dry run reports
// the same list a real converge would. Ownership covers whichever of owner and
// group were declared: an undeclared one keeps the existing ids and is not a
// change. A content diff is included when the body differs, on a real converge
// as much as on a dry run - "what changed on this host at 03:00" is the
// question a converge report exists to answer, and it used to be answerable
// only in advance.
func applyPlainFile(file types.File, test bool, record changeRecorder) (bool, string, error) {

	fileMode, err := parseFileMode(file.Mode, defaultFileMode)
	if err != nil {
		return false, "", err
	}

	ownershipMatches, err := fileOwnershipMatches(file.Path, file.Owner, file.Group)
	if err != nil {
		return false, "", err
	}

	// Stat first, then read.
	//
	// These were the other way round, so the cheap discriminator ran after the
	// expensive one and could never save it: every check of every managed file
	// read the whole file, on every converge of every host. A size that differs
	// is a definitive "this file changed" and costs one syscall, which is the
	// common case for a file that actually drifted.
	//
	// The read still happens when the sizes match, because equal length is not
	// equal content - and it is needed anyway to build the diff below.
	info, statErr := os.Stat(file.Path)

	var current []byte
	var readErr error
	sizeMatches := statErr == nil && info.Size() == int64(len(file.Content))
	if sizeMatches {
		current, readErr = os.ReadFile(file.Path)
	}

	existed := statErr == nil
	contentMatches := existed && sizeMatches && readErr == nil &&
		string(current) == file.Content && info.Mode().Perm() == fileMode
	if contentMatches && ownershipMatches {
		return false, "", nil
	}

	// Something has to change, so the current contents are needed for the diff.
	//
	// A file that cannot be read is a failure, not drift. Nil-ing current on a
	// read error made contentMatches false, diffed the desired content against
	// "", recorded it as `rewritten`, and rewrote the file - so a path that was
	// already correct but momentarily unreadable (EIO, a fuse mount, a concurrent
	// replace, a permission konfig does not have) was reported as drifted and
	// rewritten on every converge, forever, while the actual error never reached
	// anyone. It also fired every watch hanging off the resource each time.
	if existed && current == nil {
		current, readErr = os.ReadFile(file.Path)
		if readErr != nil {
			return false, "", fmt.Errorf("reading %s to compare it: %w", file.Path, readErr)
		}
	}

	body := reportableDiff(string(current), file.Content)
	switch {
	case !existed:
		record("content", "", "created")
	case body != "":
		record("content", "", "rewritten")
	}
	if existed && info.Mode().Perm() != fileMode {
		record("mode", fmt.Sprintf("%04o", info.Mode().Perm()), fmt.Sprintf("%04o", fileMode))
	}
	if !ownershipMatches {
		record("ownership", "", strings.TrimPrefix(file.Owner+":"+file.Group, ":"))
	}

	if test {
		if body != "" {
			return true, "would change\n" + body, nil
		}
		return true, "would change", nil
	}

	// Metadata-only drift is corrected in place rather than by rewriting the file.
	//
	// contentMatches folds the mode test into the content test, so a file whose
	// bytes were already right but whose mode or owner had moved fell through to
	// writeFileAtomically - which creates a temp file, writes every byte, and
	// renames. Flipping one permission bit on a 50MB file wrote 50MB, and the
	// rename gave the destination a *new inode*: the xattrs, ACLs and SELinux
	// label that writeFileAtomically's own comment warns about are lost on a
	// converge that was never meant to touch the content, the mtime moves, and
	// every inotify watcher, backup agent and file-integrity monitor on the host
	// wakes up for a change that did not happen.
	if existed && body == "" {
		if info.Mode().Perm() != fileMode {
			if err := os.Chmod(file.Path, fileMode); err != nil {
				return false, "", err
			}
		}
		if !ownershipMatches {
			if err := applyFileOwnership(file.Path, file.Owner, file.Group); err != nil {
				return false, "", err
			}
		}
		return true, "", nil
	}

	err = os.MkdirAll(filepath.Dir(file.Path), 0o755)
	if err != nil {
		return false, "", err
	}

	if err := writeFileAtomically(file, fileMode); err != nil {
		return false, "", err
	}

	if body != "" {
		return true, "changed\n" + body, nil
	}
	return true, "", nil
}

// writeFileAtomically writes the file's content through a temporary file in the
// destination's own directory, sets the mode and ownership on it, and renames it
// over the destination.
//
// The obvious version of this (WriteFile, then chmod, then chown) has two holes,
// and the mode one is a disclosure: WriteFile applies its mode only when it
// *creates* the file, so a resource tightening an existing 0644 path to 0600
// wrote the rendered secret at 0644 and only narrowed it on the next syscall.
// Anything reading the file in between - another process, a backup agent, a
// different user's shell - got the content at the old mode. WriteFile also
// truncates in place, so a reader arriving mid-write sees a partial file rather
// than either version of it.
//
// Renaming into place closes both: the mode and owner are set while the content
// still has a temporary name, and rename is atomic within a filesystem, so a
// reader sees the old file or the new one and never something in between. The
// temp file is created in the destination's directory for that reason, since a
// rename across filesystems is not a rename.
//
// One deliberate difference from the old behaviour: a fresh inode does not
// inherit the previous file's extended attributes or ACLs. konfig does not manage
// either, and on an SELinux host a new file takes its context from policy, but a
// context set by hand on the old file is not carried over.
// The existing file is read before writing: with no owner or group declared it
// keeps the ownership it already had, which in-place writes preserved for free
// but a new inode would silently hand to the agent's own user - for an agent
// running as root, quietly taking a deploy-owned file away from deploy.
//
// The temporary file carries a dot prefix, keeping a half-written file out of
// shell globs and out of the way of anything watching the directory for config,
// and every path out that is not the rename leaves nothing behind. Its mode is
// set explicitly rather than through CreateTemp's 0600, because the mode has to
// be the declared one before the file is reachable under its real name and a
// create mode would be masked by the umask anyway. The content is flushed
// before the rename, so a crash cannot leave the destination name pointing at
// an empty inode: the rename is atomic, the write behind it is not.
//
// Validation runs against the candidate before it becomes the destination,
// which is the whole point of running it here rather than after: the
// highest-blast-radius files are the ones a typo locks you out of, and `sshd -t
// -f %s` failing has to leave the working sshd_config in place. The temp file
// already exists with the declared mode and ownership, so what is checked is
// exactly what would be installed.
func writeFileAtomically(file types.File, mode os.FileMode) error {

	directory := filepath.Dir(file.Path)

	uid, gid, err := ownershipToApply(file.Path, file.Owner, file.Group)
	if err != nil {
		return err
	}

	temporary, err := os.CreateTemp(directory, ".konfig-"+filepath.Base(file.Path)+"-*")
	if err != nil {
		// The single most common first-deployment failure, and it used to
		// surface as `open /etc/nginx/.konfig-nginx.conf-2481234: permission
		// denied` - a temporary path the operator never declared, no resource
		// kind, and nothing about privilege. Write goes through a temp file and
		// a rename so a half-written config never exists on disk, which is
		// right and is also why the raw error names a path that looks like a
		// konfig bug rather than a permissions problem.
		return writeError(file.Path, directory, err)
	}
	name := temporary.Name()

	renamed := false
	defer func() {
		temporary.Close()
		if !renamed {
			os.Remove(name)
		}
	}()

	if _, err := temporary.WriteString(file.Content); err != nil {
		return writeError(file.Path, directory, err)
	}
	if err := temporary.Sync(); err != nil {
		return writeError(file.Path, directory, err)
	}
	if err := temporary.Close(); err != nil {
		return writeError(file.Path, directory, err)
	}

	if err := os.Chmod(name, mode); err != nil {
		return err
	}
	if uid >= 0 || gid >= 0 {
		if err := os.Chown(name, uid, gid); err != nil {
			return err
		}
	}

	if file.Validate != "" {
		command := file.Validate
		if strings.Contains(command, "%s") {
			command = strings.ReplaceAll(command, "%s", name)
		} else {
			command = command + " " + name
		}
		if output, err := runCommandOutput("sh", "-c", command); err != nil {
			return fmt.Errorf("validate failed, %s not written: %s",
				file.Path, strings.TrimSpace(string(output)))
		}
	}

	if err := os.Rename(name, file.Path); err != nil {
		return err
	}
	renamed = true

	// Fsync the directory, so the rename itself survives a crash.
	//
	// The temp file's contents are synced above, which makes the *data* durable;
	// the rename that publishes it is a directory operation and is not. Without
	// this a host that loses power moments after a converge can come back with
	// the old file, or with neither - having reported the change as applied. Best
	// effort, because some filesystems do not allow opening a directory for sync
	// and failing a write that already landed would be worse than the window this
	// closes.
	if directory, err := os.Open(filepath.Dir(file.Path)); err == nil {
		_ = directory.Sync()
		_ = directory.Close()
	}

	return nil
}

// ownershipToApply resolves the owner and group to set on a file being written,
// in chown's terms (-1 leaves an id alone). A declared owner or group wins; with
// neither declared, an existing file's current ids are carried onto the new inode,
// and a file that does not exist yet has nothing to carry.
func ownershipToApply(path, owner, group string) (int, int, error) {

	if owner != "" || group != "" {
		return resolveOwnership(owner, group)
	}

	uid, gid, err := fileOwnerIds(path)
	if err != nil {
		return -1, -1, nil
	}

	return uid, gid, nil
}

// maxRecordedEntries caps how many drifted entries a recursive converge names
// individually. A tree with ten thousand wrong modes is one fact, not ten
// thousand, and a report nobody can read is the same as no report; the count in
// the message stays exact whatever the cap does.
const maxRecordedEntries = 10

// applyDirectory ensures a directory exists at the path with the desired mode
// and ownership. With Recurse it converges the contents too.
//
// It used to decide the whole thing from the top-level directory and then walk
// the tree regardless, which made the report wrong in both directions at once. A
// dry run over-reported: `test` returned "would change" for any recursed tree,
// so a fleet with one recursive resource never previewed clean and any `watch` on
// it fired on every run - the report crying wolf until nobody reads it. A real
// converge under-reported the mirror image: when the top-level directory already
// matched, the walk silently corrected every entry beneath it and the resource
// still returned `unchanged`, so a tree that was actively drifting looked
// converged and a `watch` that should have restarted a service never fired.
//
// Now the tree is diffed entry by entry and only what differs is touched, so a
// clean tree is `unchanged` and a dirty one says which entries moved. The check
// and the correction happen in one walk pass, per entry - see recurseTree for why
// that is a security property and not only an efficiency one.
// The directory itself is reported field by field, the way applyPlainFile
// reports. A directory that does not exist yet has nothing to walk: it is
// created empty, and the entries a later converge finds are somebody else's.
// The walk over the contents corrects as it goes unless this is a dry run, so
// the entries it reports and the entries it fixed are the same set by
// construction, and paths are reported relative to the tree, because the
// resource id already names the root and a change list of absolute paths
// repeating it is unreadable at any width.
func applyDirectory(file types.File, test bool, record changeRecorder) (bool, string, error) {

	dirMode, err := parseFileMode(file.Mode, defaultDirMode)
	if err != nil {
		return false, "", err
	}

	// A directory the owner cannot enter is refused rather than applied.
	//
	// Without the owner's search bit a directory cannot be walked, and on a
	// recursed tree that is unrecoverable: konfig chmods the subdirectory, the
	// next walk cannot descend into it, and the resource fails on every converge
	// from then on with no path back that does not involve somebody running
	// chmod by hand. The natural spelling for a tree of config files - `0644`,
	// which is a *file* mode - lands exactly here, so it has to be caught rather
	// than obeyed.
	//
	// Stated as a failure, not silently corrected: konfig converges what a
	// document declares, and quietly turning 0644 into 0755 would be konfig
	// deciding the permissions of a directory on its own. The message names the
	// mode that does work, since that is the next thing the operator wants.
	if dirMode&0o100 == 0 {
		// The suggestion is `chmod a+X` of the declared mode: search granted
		// wherever read is, which is the directory that matches the file mode the
		// operator was thinking of. 0644 suggests 0755, 0640 suggests 0750.
		searchable := dirMode.Perm() | ((dirMode.Perm() & 0o444) >> 2)
		return false, "", fmt.Errorf(
			"file resource %q is a directory with mode %04o, which the owner cannot enter: a directory needs its search bit (did you mean %04o?)",
			file.Name, dirMode.Perm(), searchable)
	}

	info, statErr := os.Stat(file.Path)
	exists := statErr == nil && info.IsDir()

	ownershipMatches, err := fileOwnershipMatches(file.Path, file.Owner, file.Group)
	if err != nil {
		return false, "", err
	}

	topChanged := false
	switch {
	case !exists:
		record("directory", "", "created")
		topChanged = true
	default:
		if info.Mode().Perm() != dirMode {
			record("mode", fmt.Sprintf("%04o", info.Mode().Perm()), fmt.Sprintf("%04o", dirMode))
			topChanged = true
		}
		if !ownershipMatches {
			record("ownership", "", strings.TrimPrefix(file.Owner+":"+file.Group, ":"))
			topChanged = true
		}
	}

	if !exists && test {
		return true, "would change", nil
	}

	if !exists {
		if err := os.MkdirAll(file.Path, dirMode); err != nil {
			return false, "", err
		}
	}

	drifted := []string{}
	if file.Recurse {
		drifted, err = recurseTree(file, dirMode, test)
		if err != nil {
			return false, "", err
		}
	}

	if !topChanged && len(drifted) == 0 {
		return false, "", nil
	}

	for index, path := range drifted {
		if index >= maxRecordedEntries {
			break
		}
		record(relativeToTree(file.Path, path), "", "mode and ownership")
	}

	if test {
		return true, directoryMessage(len(drifted), true), nil
	}

	if topChanged {
		if err := os.Chmod(file.Path, dirMode); err != nil {
			return false, "", err
		}
		if err := applyFileOwnership(file.Path, file.Owner, file.Group); err != nil {
			return false, "", err
		}
	}

	return true, directoryMessage(len(drifted), false), nil
}

// directoryMessage names what the contents did. The top-level directory's own
// move is carried in the change list rather than repeated here, which is what
// the structured half exists for; the entry count is the part a change list
// cannot state, because it is capped and this is not.
func directoryMessage(drifted int, test bool) string {

	if drifted == 0 {
		if test {
			return "would change"
		}
		return ""
	}

	entries := "entries"
	if drifted == 1 {
		entries = "entry"
	}
	if test {
		return fmt.Sprintf("would change %d %s under the tree", drifted, entries)
	}
	return fmt.Sprintf("corrected %d %s under the tree", drifted, entries)
}

// relativeToTree names an entry the way a report reads it: relative to the
// resource's own path, falling back to the full path if the two cannot be
// related, which is a bug rather than something to hide.
func relativeToTree(root, path string) string {

	relative, err := filepath.Rel(root, path)
	if err != nil {
		return path
	}
	return relative
}

// recurseTree walks a directory resource's contents, returning the entries whose
// mode or ownership differs from what is declared and, unless this is a dry run,
// correcting each one as it is found.
//
// The declared mode is the directory mode. Files under the tree get it with the
// execute bits cleared, because a mode that makes a directory traversable makes
// a file executable, and a tree is almost never meant to be both. See the
// derivation in the walk for what applying it verbatim did.
//
// Checking and correcting in the same pass is deliberate, and not only because it
// halves the walk. Collecting paths first and chmod'ing them afterwards would
// reintroduce the privilege escalation this walk was written to close: os.Chmod
// follows a symlink, so any user who could swap an entry for a link between the
// two passes would have konfig chmod a file of their choosing, as root. Deciding
// and acting on the same directory entry leaves no window to swap anything into.
//
// It walks past symlinks without touching them, and chowns with Lchown. Nothing
// in the tree is worth following: a link's own mode is meaningless on Linux, and
// its target is either inside the tree (and walked on its own) or outside it (and
// none of this resource's business).
// WalkDir reads the type from the directory entry, so a symlink is identified
// without a stat that would follow it, and the entry's info is an lstat for the
// same reason - one that fails now, because the entry was removed mid-walk, is
// not this resource's drift. The root is skipped, since applyDirectory reports
// the resource itself and counting it would make a clean tree read as one
// drifted entry whenever the directory's own mode moved. Ownership goes through
// Lchown even though the entry is not a link: if something swaps it for one
// between the readdir and here, Lchown changes the link and not its target.
func recurseTree(file types.File, dirMode os.FileMode, test bool) ([]string, error) {

	desiredUid, desiredGid := -1, -1
	if file.Owner != "" || file.Group != "" {
		var err error
		desiredUid, desiredGid, err = resolveOwnership(file.Owner, file.Group)
		if err != nil {
			return nil, err
		}
	}

	drifted := []string{}

	err := filepath.WalkDir(file.Path, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if path == file.Path {
			return nil
		}

		info, infoErr := entry.Info()
		if infoErr != nil {
			if os.IsNotExist(infoErr) {
				return nil
			}
			return infoErr
		}

		// The declared mode is a *directory* mode, and a regular file under the
		// tree gets it with the execute bits removed.
		//
		// Applying it verbatim to everything was wrong in both directions and one
		// of them was unrecoverable. `mode = "0755"` on a tree of config files
		// made every file world-executable, silently, because it converged.
		// `mode = "0644"` - the natural spelling for a tree of config files -
		// stripped +x from every subdirectory, after which WalkDir could not
		// descend: the resource failed on the first pass and every pass after it,
		// and no amount of converging fixed it, because the walk that would
		// correct the directory could no longer reach it. A host needed a manual
		// chmod, and everything with a require on the resource was blocked
		// meanwhile.
		//
		// Derived rather than declared separately, because the two are not
		// independent: a tree an operator can traverse is one whose directories
		// carry the search bit wherever the files carry read.
		wantMode := dirMode
		if !entry.IsDir() {
			wantMode = dirMode &^ 0o111
		}

		modeWrong := info.Mode().Perm() != wantMode
		ownershipWrong, ownershipErr := entryOwnershipWrong(info, desiredUid, desiredGid)
		if ownershipErr != nil {
			return ownershipErr
		}
		if !modeWrong && !ownershipWrong {
			return nil
		}

		drifted = append(drifted, path)
		if test {
			return nil
		}

		if modeWrong {
			if chmodErr := os.Chmod(path, wantMode); chmodErr != nil {
				return chmodErr
			}
		}
		if !ownershipWrong {
			return nil
		}
		return os.Lchown(path, desiredUid, desiredGid)
	})

	return drifted, err
}

// entryOwnershipWrong reports whether an already-stat'ed entry is owned by
// somebody other than what was declared. It reads the ids off the FileInfo the
// walk already has rather than stat'ing the path again, which is both a syscall
// per entry saved and one fewer path lookup that could resolve somewhere else.
func entryOwnershipWrong(info os.FileInfo, desiredUid, desiredGid int) (bool, error) {

	if desiredUid < 0 && desiredGid < 0 {
		return false, nil
	}

	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return false, fmt.Errorf("cannot read ownership of %q on this platform", info.Name())
	}

	if desiredUid >= 0 && int(stat.Uid) != desiredUid {
		return true, nil
	}
	return desiredGid >= 0 && int(stat.Gid) != desiredGid, nil
}

// applySymlink ensures a symlink at the path points at Content (the target).
//
// Replace whatever is at the path so the link points where we want.
func applySymlink(file types.File, test bool) (bool, string, error) {

	current, err := os.Readlink(file.Path)
	if err == nil && current == file.Content {
		return false, "", nil
	}

	if test {
		return true, "would change", nil
	}

	if err := os.MkdirAll(filepath.Dir(file.Path), 0o755); err != nil {
		return false, "", err
	}

	if err := os.Remove(file.Path); err != nil && !os.IsNotExist(err) {
		return false, "", err
	}

	if err := os.Symlink(file.Content, file.Path); err != nil {
		return false, "", err
	}

	return true, "", nil
}

// applyAbsent removes the path if it exists (recursively for directories).
//
// Lstat so a dangling symlink still counts as present.
func applyAbsent(file types.File, test bool) (bool, string, error) {

	if _, err := os.Lstat(file.Path); os.IsNotExist(err) {
		return false, "", nil
	} else if err != nil {
		return false, "", err
	}

	if test {
		return true, "would remove", nil
	}

	if err := os.RemoveAll(file.Path); err != nil {
		return false, "", err
	}

	return true, "removed", nil
}

// parseFileMode parses an octal mode string, falling back to def when empty.
func parseFileMode(mode, def string) (os.FileMode, error) {

	if mode == "" {
		mode = def
	}

	parsed, err := strconv.ParseUint(mode, 8, 32)
	if err != nil {
		return 0, fmt.Errorf("invalid file mode %q: %w", mode, err)
	}

	return os.FileMode(parsed), nil
}

// fileOwnershipMatches reports whether the file's current owner and group
// already match the desired ones. Empty owner/group means "leave as is".
//
// The file does not exist yet, so ownership cannot match.
func fileOwnershipMatches(path, owner, group string) (bool, error) {

	if owner == "" && group == "" {
		return true, nil
	}

	desiredUid, desiredGid, err := resolveOwnership(owner, group)
	if err != nil {
		return false, err
	}

	currentUid, currentGid, err := fileOwnerIds(path)
	if err != nil {
		return false, nil
	}

	if desiredUid >= 0 && desiredUid != currentUid {
		return false, nil
	}
	if desiredGid >= 0 && desiredGid != currentGid {
		return false, nil
	}

	return true, nil
}

// applyFileOwnership chowns the file to the desired owner and group. Empty
// owner/group means "leave as is" (chown with -1 preserves the existing id).
func applyFileOwnership(path, owner, group string) error {

	if owner == "" && group == "" {
		return nil
	}

	desiredUid, desiredGid, err := resolveOwnership(owner, group)
	if err != nil {
		return err
	}

	return os.Chown(path, desiredUid, desiredGid)
}

// fileOwnerIds returns the numeric owner and group ids of an existing file.
func fileOwnerIds(path string) (int, int, error) {

	info, err := os.Stat(path)
	if err != nil {
		return 0, 0, err
	}

	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, 0, fmt.Errorf("cannot read ownership of %q on this platform", path)
	}

	return int(stat.Uid), int(stat.Gid), nil
}

// resolveOwnership turns an owner name and group name into numeric ids, using
// -1 (chown's "unchanged" sentinel) for an empty name.
func resolveOwnership(owner, group string) (int, int, error) {

	uid := -1
	if owner != "" {
		lookedUp, err := user.Lookup(owner)
		if err != nil {
			return 0, 0, missingPrincipal("owner", "user", owner, err)
		}
		uid, err = strconv.Atoi(lookedUp.Uid)
		if err != nil {
			return 0, 0, err
		}
	}

	gid := -1
	if group != "" {
		lookedUp, err := user.LookupGroup(group)
		if err != nil {
			return 0, 0, missingPrincipal("group", "group", group, err)
		}
		gid, err = strconv.Atoi(lookedUp.Gid)
		if err != nil {
			return 0, 0, err
		}
	}

	return uid, gid, nil
}

// surgicalEditMode is what a file gets when line_in_file or block_in_file has to
// create it.
//
// 0600 rather than 0644, because neither kind carries a mode and a file konfig
// materialises is one nobody chose permissions for. These resources edit
// /etc/sudoers, /etc/ssh/sshd_config, a credentials fragment - the cost of
// guessing too tight is a file an operator widens deliberately, and the cost of
// guessing too wide is a secret readable by every account on the host.
//
// It applies only on creation: an existing file keeps its own mode, because the
// document said nothing about permissions and taking ownership of them would be
// konfig answering a question it was not asked.
const surgicalEditMode = os.FileMode(0o600)

// writeEditedFile writes back a file that line_in_file or block_in_file has
// edited, atomically and without changing its permissions.
//
// Both used to call os.WriteFile with a hardcoded 0644. That truncates in place,
// so a reader arriving mid-write - sshd re-reading its config, sudo resolving a
// rule, the mount at boot reading fstab - sees a partial file, which is precisely
// the failure the `file` resource was rewritten to eliminate while the atomic
// writer sat unused in the same package. And the 0644 meant a file either of them
// created was world-readable with no way for the document to say otherwise.
func writeEditedFile(path, content string) error {

	mode := surgicalEditMode
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	}

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}

	return writeFileAtomically(types.File{Path: path, Content: content}, mode)
}

// maximumDiffLines bounds the diff a report carries.
//
// diff.Unified is unbounded in its output: maxCells bounds the LCS table, and
// above it the renderer emits every line of both sides, so a multi-megabyte file
// that changed wholesale produced a diff larger than the file. That string goes
// into the resource message, is inlined into the report text, and travels a
// second time in the per-resource result - against a message bus whose default
// payload ceiling is a megabyte. Past it the agent substitutes an error payload
// and the *entire* converge report is lost: forty resources' verdicts and
// failure reasons replaced by one line about the bus, because of one file.
//
// A hundred lines is enough to see what changed in a config file, which is what
// this is for. Anything bigger is a question for `konfig files get`, not a
// report line.
const maximumDiffLines = 100

// reportableDiff renders a file change for an operator to read, rather than for
// a patch tool to apply.
func reportableDiff(current, wanted string) string {

	// Binary content is not diffable, and rendering it put NULs and stray bytes
	// straight into the report. Checked before the diff rather than after,
	// because the expensive part is the diff.
	if isBinary(current) || isBinary(wanted) {
		if current == wanted {
			return ""
		}
		return fmt.Sprintf("binary content differs (%d bytes on the host, %d declared); konfig does not diff binary files",
			len(current), len(wanted))
	}

	body := diff.Unified(current, wanted)
	if body == "" {
		return ""
	}

	lines := strings.Split(body, "\n")
	if len(lines) <= maximumDiffLines {
		return body
	}

	return strings.Join(lines[:maximumDiffLines], "\n") +
		fmt.Sprintf("\n[konfig: diff truncated to the first %d lines; %d more differ]",
			maximumDiffLines, len(lines)-maximumDiffLines)
}

// isBinary reports whether content should be treated as bytes rather than text.
//
// A NUL in the first few kilobytes, which is the same heuristic git uses and is
// right for the thing being asked here: whether a human can read the diff.
func isBinary(content string) bool {

	window := content
	if len(window) > 8000 {
		window = window[:8000]
	}
	return strings.ContainsRune(window, 0)
}

// writeError explains a failed write in terms of the resource, not the
// temporary file konfig happened to be using.
//
// konfig writes through a temporary file in the destination's directory and
// renames it over the target, so a half-written configuration never exists on
// disk. That is the right design and it is also why the raw error is confusing:
// it names a dotted path the operator never wrote, which reads as a konfig bug
// rather than as the permissions problem it usually is.
func writeError(path string, directory string, err error) error {

	if errors.Is(err, os.ErrPermission) {
		return fmt.Errorf("cannot write %s: permission denied. konfig writes through a temporary file in %s "+
			"and renames it over the destination, so that directory must be writable by the user the agent "+
			"runs as (uid %d); a path under /etc needs root", path, directory, os.Geteuid())
	}

	if errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("cannot write %s: %s does not exist. konfig does not create a file's parent "+
			"directories - declare one as a file resource with ensure = \"directory\" and require it",
			path, directory)
	}

	return fmt.Errorf("cannot write %s: %w (konfig writes through a temporary file in %s and renames it "+
		"over the destination)", path, err, directory)
}

// missingPrincipal explains an owner or group that does not exist on the host.
//
// `resolving owner "deploy": user: unknown user deploy` is accurate and
// unhelpful, and the mistake behind it is one the ordering makes easy to
// stumble into: buildNodes places files before groups and users, so the natural
// document - a user, and a file they own - fails on its first converge unless
// the author happened to know to write a requisite. Naming the requisite is the
// whole value of the message; the reason it is needed is the rest.
func missingPrincipal(field string, kind string, name string, err error) error {

	if errors.Is(err, user.UnknownUserError(name)) || errors.Is(err, user.UnknownGroupError(name)) {
		return fmt.Errorf("%s %q does not exist on this host: declare it as a %s resource and add "+
			"require = [%s.%s], since konfig converges files before users and groups unless a requisite says otherwise",
			field, name, kind, kind, name)
	}

	return fmt.Errorf("resolving %s %q: %w", field, name, err)
}
