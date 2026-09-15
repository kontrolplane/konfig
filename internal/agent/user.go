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
		if err := requireTool("user", account.Name, "userdel"); err != nil {
			return false, "", err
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
		if err := requireTool("user", account.Name, "useradd"); err != nil {
			return false, "", err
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
	// The declared gid is resolved to a number before it is compared.
	//
	// `gid` is free-form and unvalidated, and usermod -g accepts a group *name* -
	// but os/user always reports Gid numerically, so `gid = "docker"` never
	// compared equal to anything. usermod ran on every converge, the resource
	// reported changed forever, and anything watching it restarted every five
	// minutes. Resolving the declared side is what makes the comparison answer
	// the question actually being asked: is this account in that group.
	if account.GID != "" {
		declaredGid, err := resolveGroupId(account.GID)
		if err != nil {
			return false, "", err
		}
		if declaredGid != existing.Gid {
			modArgs = append(modArgs, "-g", account.GID)
		}
	}
	if account.Home != "" && account.Home != existing.HomeDir {
		modArgs = append(modArgs, "-d", account.Home, "-m")
	}
	// currentShell falls back to the account os/user resolved, so an NSS-backed
	// host - SSSD, LDAP, winbind - is not read as "no shell" and re-usermod'd on
	// every converge. /etc/passwd is only the fast path.
	if account.Shell != "" && account.Shell != currentShell(account.Name, existing) {
		modArgs = append(modArgs, "-s", account.Shell)
	}

	if len(modArgs) > 0 {
		if test {
			return true, "would update", nil
		}
		if err := requireTool("user", account.Name, "usermod"); err != nil {
			return false, "", err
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

// resolveGroupId turns a declared gid - which may be a number or a group name -
// into the numeric form os/user reports, so the two can be compared.
//
// A name that does not resolve is an error rather than a silent mismatch: the
// document asked for a group this host does not have, and running `usermod -g`
// with it would fail anyway, one converge later and with a worse message.
func resolveGroupId(gid string) (string, error) {

	if _, err := strconv.Atoi(gid); err == nil {
		return gid, nil
	}

	group, err := user.LookupGroup(gid)
	if err != nil {
		return "", fmt.Errorf("group %q does not resolve on this host: %w", gid, err)
	}
	return group.Gid, nil
}

// currentShell reads the login shell for a user.
//
// /etc/passwd is the fast path and covers the ordinary host. It is not the only
// source of accounts though: on an SSSD, LDAP or winbind host a user resolves
// through NSS and is absent from the file entirely, so reading only the file
// returned "" for every such account - which never equalled the declared shell,
// so usermod -s ran on every converge and the resource reported changed forever.
// The account os/user already resolved is the fallback, since it went through
// NSS to find the user in the first place.
func currentShell(name string, existing *user.User) string {

	contents, err := os.ReadFile("/etc/passwd")
	if err == nil {
		for _, line := range strings.Split(string(contents), "\n") {
			fields := strings.Split(line, ":")
			if len(fields) >= 7 && fields[0] == name {
				return fields[6]
			}
		}
	}

	if existing == nil {
		return ""
	}

	// getent goes through NSS, so it answers for a directory-backed account the
	// file cannot. Only reached when the file did not have the user, which on an
	// ordinary host is never - so this does not put a fork on the common path.
	output, probeErr := probeOutput("getent", "passwd", name)
	if probeErr != nil {
		return ""
	}
	fields := strings.Split(strings.TrimSpace(string(output)), ":")
	if len(fields) >= 7 {
		return fields[6]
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
