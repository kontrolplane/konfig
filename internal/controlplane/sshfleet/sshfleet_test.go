package sshfleet

import (
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/sshexec"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Every fleet function an agent serves, an ssh host now serves too. It used to be
// ping, command and converge, which made a part-agentless fleet render as half a
// fleet: the same selector that reached every host for `command` reached only
// some of them for `package`.
func TestRunnable(t *testing.T) {

	runnable := map[string]bool{
		"ping": true, "command": true, "converge": true,
		"package": true, "service": true, "file": true, "query": true, "reboot": true,
		// Not a function konfig has, and the empty string is what an unset one
		// arrives as: neither may quietly match hosts.
		"restart-the-world": false, "": false,
	}

	for function, want := range runnable {
		if Runnable(function) != want {
			t.Errorf("Runnable(%q) = %v, want %v", function, Runnable(function), want)
		}
	}
}

// Everything that runs the applier needs the binary to push. ping and command
// deliberately do not, so a controlplane with SSH configured and no applier
// binary still reaches its inventory for pure remote execution.
func TestMatchingWhatNeedsTheApplier(t *testing.T) {

	runner := New(nil, nil, nil, sshexec.Config{}, "")

	for _, function := range []string{"converge", "package", "service", "file", "query", "reboot"} {
		if hosts := runner.Matching(uuid.New(), types.Selector{}, function); hosts != nil {
			t.Errorf("%q matched ssh hosts with no applier binary configured: %v", function, hosts)
		}
	}

	for _, function := range []string{"ping", "command"} {
		if needsApplier(function) {
			t.Errorf("%q was made to need the applier, which would strand a deployment that never set one", function)
		}
	}
}

func TestMatchingWithoutADatabase(t *testing.T) {

	// No database means no ssh inventory, so a run never matches ssh hosts
	// regardless of function.
	runner := New(nil, nil, nil, sshexec.Config{}, "/opt/konfig/konfig-agent")

	if hosts := runner.Matching(uuid.New(), types.Selector{}, "command"); hosts != nil {
		t.Errorf("expected no ssh hosts without a database, got %v", hosts)
	}
}

func TestMergeFacts(t *testing.T) {

	// Reported host facts overlay declared facts: os/arch win from the host,
	// role/environment remain from the declaration.
	declared := map[string]string{"role": "database", "environment": "production", "arch": "wrong"}

	merged := MergeFacts(declared, `{"os":"linux","arch":"arm64"}`)
	if merged["role"] != "database" || merged["environment"] != "production" {
		t.Errorf("declared facts should survive: %v", merged)
	}
	if merged["os"] != "linux" || merged["arch"] != "arm64" {
		t.Errorf("reported facts should win: %v", merged)
	}

	// Malformed reported JSON leaves the declared facts untouched.
	if got := MergeFacts(declared, "not json"); got["arch"] != "wrong" {
		t.Errorf("bad reported json should not clobber declared facts: %v", got)
	}
}

func TestInlineFileSourcesDropsUnsupported(t *testing.T) {

	runner := New(nil, nil, nil, sshexec.Config{}, "")

	state := types.DesiredState{Files: []types.File{
		{Name: "plain", Path: "/a", Content: "x"},
		{Name: "bad", Path: "/b", Source: "https://example.com/f"},
	}}

	runner.InlineFileSources(uuid.New(), &state)

	if len(state.Files) != 1 || state.Files[0].Name != "plain" {
		t.Errorf("a file with a non-konfig:// source should be dropped, got %v", state.Files)
	}
}
