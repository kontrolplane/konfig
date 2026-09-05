package agent

import (
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyUserResource converges a user account to present or absent using the
// host's useradd/usermod/userdel tools. uid/gid/shell/home are set at creation
// and reconciled on an existing account; authorized keys are managed every run.
func applyUserResource(account types.UserAccount, test bool) (bool, string, error) {

	if account.Name == "" {
		return false, "", fmt.Errorf("user resource is missing a name")
	}

	existing, lookupErr := user.Lookup(account.Name)
	exists := lookupErr == nil

	switch account.Ensure {
	case "absent":
		if !exists {
			return false, "", nil
		}
		if test {
			return true, "would remove", nil
		}
		return true, "", runCommand("userdel", "-r", account.Name)

	case "present", "":
		return applyUserPresent(account, existing, exists, test)

	default:
		return false, "", fmt.Errorf("user resource %q has invalid ensure %q", account.Name, account.Ensure)
	}
}

// applyUserPresent creates the account or reconciles drift on an existing one.
// If a group with the user's name already exists - the common pattern of
// declaring a group and then a same-named user in it - useradd would fail
// trying to recreate it, so it is made the primary group explicitly.
func applyUserPresent(account types.UserAccount, existing *user.User, exists, test bool) (bool, string, error) {

	if !exists {
		if test {
			return true, "would create", nil
		}
		_, sameNameGroupErr := user.LookupGroup(account.Name)
		args := useraddArgs(account, sameNameGroupErr == nil)
		if err := runCommand("useradd", args...); err != nil {
			return false, "", err
		}
		if _, err := applyAuthorizedKeys(account, false); err != nil {
			return false, "", err
		}
		return true, "created", nil
	}

	changed := false
	modArgs := []string{}
	if account.UID != "" && account.UID != existing.Uid {
		modArgs = append(modArgs, "-u", account.UID)
	}
	if account.GID != "" && account.GID != existing.Gid {
		modArgs = append(modArgs, "-g", account.GID)
	}
	if account.Home != "" && account.Home != existing.HomeDir {
		modArgs = append(modArgs, "-d", account.Home, "-m")
	}
	if account.Shell != "" && account.Shell != currentShell(account.Name) {
		modArgs = append(modArgs, "-s", account.Shell)
	}

	if len(modArgs) > 0 {
		if test {
			return true, "would update", nil
		}
		if err := runCommand("usermod", append(modArgs, account.Name)...); err != nil {
			return false, "", err
		}
		changed = true
	}

	keysChanged, err := applyAuthorizedKeys(account, test)
	if err != nil {
		return false, "", err
	}

	return changed || keysChanged, "", nil
}

// useraddArgs builds the useradd argument list. When no gid is given but a
// group with the user's name already exists, it is used as the primary group
// with -g, so useradd does not fail trying to create a group that is there.
func useraddArgs(account types.UserAccount, sameNameGroupExists bool) []string {
	args := []string{}
	if account.UID != "" {
		args = append(args, "-u", account.UID)
	}
	switch {
	case account.GID != "":
		args = append(args, "-g", account.GID)
	case sameNameGroupExists:
		args = append(args, "-g", account.Name)
	}
	if account.Shell != "" {
		args = append(args, "-s", account.Shell)
	}
	if account.Home != "" {
		args = append(args, "-d", account.Home, "-m")
	}
	args = append(args, account.Name)
	return args
}

// currentShell reads the login shell for a user from /etc/passwd.
func currentShell(name string) string {

	contents, err := os.ReadFile("/etc/passwd")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(contents), "\n") {
		fields := strings.Split(line, ":")
		if len(fields) >= 7 && fields[0] == name {
			return fields[6]
		}
	}
	return ""
}

// applyAuthorizedKeys writes the account's authorized_keys file when it differs
// from the desired set. No keys means the file is left untouched.
//
// Best-effort: hand the .ssh tree to the account so ssh accepts it.
func applyAuthorizedKeys(account types.UserAccount, test bool) (bool, error) {

	if len(account.AuthorizedKeys) == 0 {
		return false, nil
	}

	home := account.Home
	if home == "" {
		if u, err := user.Lookup(account.Name); err == nil {
			home = u.HomeDir
		}
	}
	if home == "" {
		return false, fmt.Errorf("cannot manage authorized_keys for %q: unknown home directory", account.Name)
	}

	desired := strings.Join(account.AuthorizedKeys, "\n") + "\n"
	path := filepath.Join(home, ".ssh", "authorized_keys")

	current, err := os.ReadFile(path)
	if err == nil && string(current) == desired {
		return false, nil
	}

	if test {
		return true, nil
	}

	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return false, err
	}
	if err := os.WriteFile(path, []byte(desired), 0o600); err != nil {
		return false, err
	}

	if u, err := user.Lookup(account.Name); err == nil {
		uid, _ := strconv.Atoi(u.Uid)
		gid, _ := strconv.Atoi(u.Gid)
		_ = os.Chown(filepath.Dir(path), uid, gid)
		_ = os.Chown(path, uid, gid)
	}

	return true, nil
}
