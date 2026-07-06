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

const defaultFileMode = "0644"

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

// applyFileResource converges a file resource. It checks the current content,
// mode, and ownership first and only writes when they differ. In test mode it
// reports whether it would change without writing anything.
func applyFileResource(file types.File, test bool) (bool, string, error) {

	if file.Path == "" {
		return false, "", fmt.Errorf("file %q is missing a path", file.Name)
	}

	mode := file.Mode
	if mode == "" {
		mode = defaultFileMode
	}

	parsedMode, err := strconv.ParseUint(mode, 8, 32)
	if err != nil {
		return false, "", fmt.Errorf("invalid file mode %q: %w", mode, err)
	}
	fileMode := os.FileMode(parsedMode)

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
