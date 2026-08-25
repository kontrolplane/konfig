package agent

import (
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

	// The one-off `file` fleet function has no report to record into, so changes
	// are discarded here rather than the applier needing to know the difference.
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

func applyFileResource(file types.File, test bool, record changeRecorder) (bool, string, error) {

	if file.Path == "" {
		return false, "", fmt.Errorf("file %q is missing a path", file.Name)
	}

	// Pull konfig:// content (by hash) from the controlplane before converging.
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
func applyPlainFile(file types.File, test bool, record changeRecorder) (bool, string, error) {

	fileMode, err := parseFileMode(file.Mode, defaultFileMode)
	if err != nil {
		return false, "", err
	}

	ownershipMatches, err := fileOwnershipMatches(file.Path, file.Owner, file.Group)
	if err != nil {
		return false, "", err
	}

	current, readErr := os.ReadFile(file.Path)
	info, statErr := os.Stat(file.Path)
	existed := readErr == nil && statErr == nil
	contentMatches := existed && string(current) == file.Content && info.Mode().Perm() == fileMode
	if contentMatches && ownershipMatches {
		return false, "", nil
	}

	// What moved, field by field. Recorded before the write so a dry run reports
	// the same list a real converge would.
	body := diff.Unified(string(current), file.Content)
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
		// The declared owner/group, whichever were asked for: an undeclared one
		// keeps the existing ids and is not a change.
		record("ownership", "", strings.TrimPrefix(file.Owner+":"+file.Group, ":"))
	}

	if test {
		// Include a content diff when the body differs, so a dry run shows what
		// would actually change, not just that something would.
		if body != "" {
			return true, "would change\n" + body, nil
		}
		return true, "would change", nil
	}

	err = os.MkdirAll(filepath.Dir(file.Path), 0o755)
	if err != nil {
		return false, "", err
	}

	if err := writeFileAtomically(file, fileMode); err != nil {
		return false, "", err
	}

	// The diff on a real converge too, not only on a dry run: "what changed on
	// this host at 03:00" is the question a converge report exists to answer, and
	// it was only answerable in advance.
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
func writeFileAtomically(file types.File, mode os.FileMode) error {

	directory := filepath.Dir(file.Path)

	// Read before writing: with no owner or group declared, the file keeps the
	// ownership it already had. In-place writes preserved it for free; a new inode
	// would otherwise silently become the agent's own user, which for an agent
	// running as root means quietly taking a `deploy`-owned file away from deploy.
	uid, gid, err := ownershipToApply(file.Path, file.Owner, file.Group)
	if err != nil {
		return err
	}

	// The dot prefix keeps a half-written file out of shell globs, and out of the
	// way of anything watching the directory for config.
	temporary, err := os.CreateTemp(directory, ".konfig-"+filepath.Base(file.Path)+"-*")
	if err != nil {
		return err
	}
	name := temporary.Name()

	// Any path out of here that is not the rename leaves nothing behind.
	renamed := false
	defer func() {
		temporary.Close()
		if !renamed {
			os.Remove(name)
		}
	}()

	if _, err := temporary.WriteString(file.Content); err != nil {
		return err
	}
	// Flushed before the rename so a crash cannot leave the destination name
	// pointing at an empty inode: the rename is atomic, the write behind it is not.
	if err := temporary.Sync(); err != nil {
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}

	// Explicitly, rather than through CreateTemp's 0600: the mode has to be the
	// declared one before the file is reachable under its real name, and a create
	// mode would be masked by the umask anyway.
	if err := os.Chmod(name, mode); err != nil {
		return err
	}
	if uid >= 0 || gid >= 0 {
		if err := os.Chown(name, uid, gid); err != nil {
			return err
		}
	}

	// Validate the candidate before it becomes the destination. This is the whole
	// point of running it here rather than after: the highest-blast-radius files
	// are the ones a typo locks you out of, and `sshd -t -f %s` failing has to
	// leave the working sshd_config in place. The temp file already exists with
	// the declared mode and ownership, so what is checked is exactly what would
	// be installed.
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
func applyDirectory(file types.File, test bool, record changeRecorder) (bool, string, error) {

	dirMode, err := parseFileMode(file.Mode, defaultDirMode)
	if err != nil {
		return false, "", err
	}

	info, statErr := os.Stat(file.Path)
	exists := statErr == nil && info.IsDir()

	ownershipMatches, err := fileOwnershipMatches(file.Path, file.Owner, file.Group)
	if err != nil {
		return false, "", err
	}

	// The directory itself, field by field, the way applyPlainFile reports.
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

	// Nothing to walk in a directory that does not exist yet: it is created empty,
	// and the entries a later converge finds are somebody else's.
	if !exists && test {
		return true, "would change", nil
	}

	if !exists {
		if err := os.MkdirAll(file.Path, dirMode); err != nil {
			return false, "", err
		}
	}

	// The contents. The walk corrects as it goes unless this is a dry run, so the
	// entries it reports and the entries it fixed are the same set by construction.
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

	// Relative to the tree, because the resource id already names the root and a
	// change list of absolute paths repeating it is unreadable at any width.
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

	// WalkDir reads the type from the directory entry, so a symlink is identified
	// without a stat that would follow it.
	err := filepath.WalkDir(file.Path, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return nil
		}
		// The resource itself is reported by applyDirectory; this walk is about its
		// contents, and counting the root would make a clean tree read as one drifted
		// entry whenever the directory's own mode moved.
		if path == file.Path {
			return nil
		}

		// Info on the entry, which is an lstat and so does not follow anything. A
		// stat that fails now (the entry was removed mid-walk) is not this
		// resource's drift.
		info, infoErr := entry.Info()
		if infoErr != nil {
			if os.IsNotExist(infoErr) {
				return nil
			}
			return infoErr
		}

		modeWrong := info.Mode().Perm() != dirMode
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
			if chmodErr := os.Chmod(path, dirMode); chmodErr != nil {
				return chmodErr
			}
		}
		if !ownershipWrong {
			return nil
		}
		// Lchown even though the entry is not a link: if something swaps it for one
		// between the readdir and here, Lchown changes the link and not its target.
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

	// Replace whatever is at the path so the link points where we want.
	if err := os.Remove(file.Path); err != nil && !os.IsNotExist(err) {
		return false, "", err
	}

	if err := os.Symlink(file.Content, file.Path); err != nil {
		return false, "", err
	}

	return true, "", nil
}

// applyAbsent removes the path if it exists (recursively for directories).
func applyAbsent(file types.File, test bool) (bool, string, error) {

	// Lstat so a dangling symlink still counts as present.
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
		// The file does not exist yet, so ownership cannot match.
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
			return 0, 0, fmt.Errorf("resolving owner %q: %w", owner, err)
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
			return 0, 0, fmt.Errorf("resolving group %q: %w", group, err)
		}
		gid, err = strconv.Atoi(lookedUp.Gid)
		if err != nil {
			return 0, 0, err
		}
	}

	return uid, gid, nil
}
