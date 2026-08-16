package controlplane

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// What an `env://` or `file://` value is allowed to reach.
//
// These two schemes let a `value` block pull a secret out of the controlplane's
// own environment or filesystem, for fleets whose secrets already live in
// something else. Unrestricted, they are an exfiltration path rather than an
// integration: the config repo is untrusted input (anyone who can open a pull
// request chooses what is in it), and the controlplane resolves the reference and
// ships the plaintext into an agent's rendered state. `file:///etc/shadow` reads
// the host's hashes; `env://KONFIG_MASTER_KEY` reads the key that wraps every
// organisation's sealing private key, which is every secret konfig has.
// `gatherFiles` was hardened against the same idea in symlink form; these two
// were left open.
//
// So both are allow-listed, and both are closed until an operator opens them. An
// unresolved marker is left in place with a logged error (revealSecrets already
// works that way), so a deployment that was using these sees the config stop
// resolving and a line saying why, rather than a silently empty secret.
const (
	// secretEnvAllowEnv names the environment variables a value may read, comma
	// separated. A trailing * makes an entry a prefix: "APP_*".
	secretEnvAllowEnv = "SECRETS_ENV_ALLOW"
	// secretFileRootEnv is the one directory a file:// value may read inside.
	secretFileRootEnv = "SECRETS_FILE_ROOT"
)

// deniedEnv are konfig's own secrets. They are refused even when the allow-list
// would match them, because an operator who allows "KONFIG_*" for their own
// variables is not thereby choosing to hand the master key to a config repo.
var deniedEnv = map[string]bool{
	"KONFIG_MASTER_KEY":       true,
	"JWT_SIGNING_TOKEN":       true,
	"GITHUB_APP_PRIVATE_KEY":  true,
	"GITHUB_CLIENT_SECRET":    true,
	"AGENT_TOKEN":             true,
	"AGENT_ENROLMENT_TOKEN":   true,
	"NATS_TOKEN":              true,
	"BASIC_AUTH_PASSWORD":     true,
	"POSTGRES_PASSWORD":       true,
	"DATABASE_URL":            true,
	"KONFIG_SSH_KEY":          true,
	"KONFIG_APPLIER_BINARY":   true,
	"GIT_SOURCE_INSTALLATION": true,
}

// envValueAllowed reports whether a value may read this environment variable.
func envValueAllowed(name, allowList string) error {

	name = strings.TrimSpace(name)
	if name == "" {
		return fmt.Errorf("env:// needs a variable name")
	}
	if deniedEnv[strings.ToUpper(name)] {
		return fmt.Errorf("environment variable %q is one of konfig's own secrets and is never readable from a value", name)
	}

	entries := splitList(allowList)
	if len(entries) == 0 {
		return fmt.Errorf("no environment variable is readable from a value: set %s to the names a config repo may read", secretEnvAllowEnv)
	}

	for _, entry := range entries {
		if prefix, ok := strings.CutSuffix(entry, "*"); ok {
			if strings.HasPrefix(name, prefix) {
				return nil
			}
			continue
		}
		if entry == name {
			return nil
		}
	}

	return fmt.Errorf("environment variable %q is not in %s", name, secretEnvAllowEnv)
}

// fileValuePath resolves a file:// path and reports whether it is inside the
// configured root. Symlinks are resolved before the containment check, so a link
// planted inside the root cannot point out of it.
func fileValuePath(path, root string) (string, error) {

	path = strings.TrimSpace(path)
	if path == "" {
		return "", fmt.Errorf("file:// needs a path")
	}

	root = strings.TrimSpace(root)
	if root == "" {
		return "", fmt.Errorf("no file is readable from a value: set %s to the directory a config repo may read inside", secretFileRootEnv)
	}

	resolvedRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", fmt.Errorf("%s %q cannot be read: %w", secretFileRootEnv, root, err)
	}

	// The file itself must exist to be resolved, which is also the case where
	// reading it would fail anyway.
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", fmt.Errorf("%q cannot be read: %w", path, err)
	}

	relative, err := filepath.Rel(resolvedRoot, resolved)
	if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("%q is outside %s (%s)", path, secretFileRootEnv, resolvedRoot)
	}

	return resolved, nil
}

// splitList parses a comma-separated setting, ignoring blanks.
func splitList(raw string) []string {

	entries := []string{}
	for _, entry := range strings.Split(raw, ",") {
		entry = strings.TrimSpace(entry)
		if entry != "" {
			entries = append(entries, entry)
		}
	}

	return entries
}

// secretEnvAllowList and secretFileRoot read the two settings at resolve time, so
// a deployment can change them without a rebuild.
func secretEnvAllowList() string { return os.Getenv(secretEnvAllowEnv) }
func secretFileRoot() string     { return os.Getenv(secretFileRootEnv) }
