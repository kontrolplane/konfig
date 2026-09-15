package agent

import (
	"slices"
	"strings"
	"testing"
)

// Every command konfig runs on a host gets an environment konfig built, not the
// one the agent happens to have been started with.
func TestTheExecEnvironmentIsBuiltRatherThanInherited(t *testing.T) {

	// The credential that joins the fleet. It reaches operator-authored command
	// resources and facts.d scripts otherwise, which is a credential handed to
	// arbitrary code on every host.
	t.Setenv("AGENT_TOKEN", "the-fleet-joining-secret")
	t.Setenv("NATS_URL", "nats://user:password@bus:4222")
	t.Setenv("KONFIG_MASTER_KEY", "a-master-key")

	environment := buildExecEnvironment()

	for _, entry := range environment {
		for _, secret := range []string{"the-fleet-joining-secret", "nats://user:password@bus:4222", "a-master-key"} {
			if strings.Contains(entry, secret) {
				t.Errorf("a konfig credential reached the command environment: %q", entry)
			}
		}
	}

	want := map[string]string{
		"LC_ALL":              "C",
		"LANG":                "C",
		"GIT_TERMINAL_PROMPT": "0",
		"GIT_ASKPASS":         "",
		"DEBIAN_FRONTEND":     "noninteractive",
	}
	for name, value := range want {
		if got, ok := lookup(environment, name); !ok || got != value {
			t.Errorf("%s = %q (present=%v), want %q", name, got, ok, value)
		}
	}

	// Exactly once each, or a duplicate inherited entry could win depending on
	// how the child's libc reads the block.
	for name := range want {
		if n := count(environment, name); n != 1 {
			t.Errorf("%s appears %d times, want once", name, n)
		}
	}
}

// PATH is deterministic unless the operator set one, because commandExists and
// detectPackageManager resolve against it - so an inherited PATH meant *which
// package manager konfig found* could depend on how the agent was started.
func TestThePathIsDeterministicUnlessSet(t *testing.T) {

	t.Setenv("PATH", "")
	if got, _ := lookup(buildExecEnvironment(), "PATH"); got != execPath {
		t.Errorf("PATH = %q, want the default %q", got, execPath)
	}

	t.Setenv("PATH", "/opt/custom/bin:/usr/bin")
	if got, _ := lookup(buildExecEnvironment(), "PATH"); got != "/opt/custom/bin:/usr/bin" {
		t.Errorf("PATH = %q, want the operator's own", got)
	}
}

// Everything that is not konfig's own is carried through, so a host's proxy
// settings, CA bundle or JAVA_HOME still reach the commands that need them.
func TestUnrelatedEnvironmentIsCarriedThrough(t *testing.T) {

	t.Setenv("HTTPS_PROXY", "http://proxy.internal:3128")

	if got, ok := lookup(buildExecEnvironment(), "HTTPS_PROXY"); !ok || got != "http://proxy.internal:3128" {
		t.Errorf("HTTPS_PROXY = %q (present=%v), want the host's own", got, ok)
	}
}

func lookup(environment []string, name string) (string, bool) {
	for _, entry := range environment {
		if key, value, found := strings.Cut(entry, "="); found && key == name {
			return value, true
		}
	}
	return "", false
}

func count(environment []string, name string) int {
	n := 0
	for _, entry := range environment {
		if key, _, found := strings.Cut(entry, "="); found && key == name {
			n++
		}
	}
	return n
}

// A guard on the drop list itself: every name in it must be one konfig sets for
// its own use, so this fails loudly if something a host needs is ever added.
func TestTheDropListIsOnlyKonfigsOwnCredentials(t *testing.T) {
	for _, name := range konfigSecretEnv {
		if !slices.Contains([]string{"AGENT_TOKEN", "NATS_URL", "KONFIG_MASTER_KEY", "JWT_SIGNING_TOKEN"}, name) {
			t.Errorf("%s is dropped from the command environment; is it really konfig's own credential?", name)
		}
	}
}
