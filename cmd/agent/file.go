package main

import (
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"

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

	changed, message, err := applyFileResource(file, false)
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
func applyFileResource(file types.File, test bool) (bool, string, error) {

	if file.Path == "" {
		return false, "", fmt.Errorf("file %q is missing a path", file.Name)
	}

	// Pull konfig:// content (by hash) from the controlplane before converging.
	if err := resolveFileSource(&file); err != nil {
		return false, "", err
	}

	switch file.Ensure {
	case "", "file":
		return applyPlainFile(file, test)
	case "directory":
		return applyDirectory(file, test)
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
func applyPlainFile(file types.File, test bool) (bool, string, error) {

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
	contentMatches := readErr == nil && statErr == nil && string(current) == file.Content && info.Mode().Perm() == fileMode
	if contentMatches && ownershipMatches {
		return false, "", nil
	}

	if test {
		// Include a content diff when the body differs, so a dry run shows what
		// would actually change, not just that something would.
		if diff := unifiedDiff(string(current), file.Content); diff != "" {
			return true, "would change\n" + diff, nil
		}
		return true, "would change", nil
	}

	err = os.MkdirAll(filepath.Dir(file.Path), 0o755)
	if err != nil {
		return false, "", err
	}

	err = os.WriteFile(file.Path, []byte(file.Content), fileMode)
	if err != nil {
		return false, "", err
	}

	// WriteFile only applies the mode when it creates the file; chmod covers
	// pre-existing files.
	err = os.Chmod(file.Path, fileMode)
	if err != nil {
		return false, "", err
	}

	err = applyFileOwnership(file.Path, file.Owner, file.Group)
	if err != nil {
		return false, "", err
	}

	return true, "", nil
}

// applyDirectory ensures a directory exists at the path with the desired mode
// and ownership. With Recurse it applies mode and ownership to the contents too.
func applyDirectory(file types.File, test bool) (bool, string, error) {

	dirMode, err := parseFileMode(file.Mode, defaultDirMode)
	if err != nil {
		return false, "", err
	}

	info, statErr := os.Stat(file.Path)
	exists := statErr == nil && info.IsDir()
	modeMatches := exists && info.Mode().Perm() == dirMode

	ownershipMatches, err := fileOwnershipMatches(file.Path, file.Owner, file.Group)
	if err != nil {
		return false, "", err
	}

	// ponytail: non-recurse converges are cheap to check; a recurse always walks
	// the tree, so it reports "changed" whenever recurse is requested rather than
	// diffing every entry first.
	if exists && modeMatches && ownershipMatches && !file.Recurse {
		return false, "", nil
	}

	if test {
		return true, "would change", nil
	}

	if err := os.MkdirAll(file.Path, dirMode); err != nil {
		return false, "", err
	}
	if err := os.Chmod(file.Path, dirMode); err != nil {
		return false, "", err
	}
	if err := applyFileOwnership(file.Path, file.Owner, file.Group); err != nil {
		return false, "", err
	}

	if file.Recurse {
		err := filepath.Walk(file.Path, func(path string, _ os.FileInfo, err error) error {
			if err != nil {
				return err
			}
			if chmodErr := os.Chmod(path, dirMode); chmodErr != nil {
				return chmodErr
			}
			return applyFileOwnership(path, file.Owner, file.Group)
		})
		if err != nil {
			return false, "", err
		}
	}

	if exists && modeMatches && ownershipMatches {
		return false, "", nil
	}
	return true, "", nil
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
