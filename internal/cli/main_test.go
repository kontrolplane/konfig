package cli

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestParseFacts checks a bare key is an existence test rather than an error:
// `--fact datacenter` targets every agent reporting the fact at all. What must
// still be refused is a mistyped operator, which would otherwise read as a bare
// key and silently widen the run (see TestParseFactRejectsNonsense).
func TestParseFacts(t *testing.T) {

	empty, err := parseFacts(nil)
	if err != nil || len(empty.Requirements) != 0 {
		t.Errorf("no facts: got %v, err %v; want match-all", empty.Requirements, err)
	}

	sel, err := parseFacts(factList{"role=web", "env=prod*"})
	if err != nil {
		t.Fatalf("parseFacts: %v", err)
	}
	if len(sel.Requirements) != 2 {
		t.Fatalf("got %d requirements, want 2", len(sel.Requirements))
	}
	if sel.Requirements[0].Operator != types.OperatorEquals || sel.Requirements[0].Value != "web" {
		t.Errorf("first requirement = %+v, want equals web", sel.Requirements[0])
	}
	if sel.Requirements[1].Operator != types.OperatorMatches {
		t.Errorf("glob value should use matches, got %s", sel.Requirements[1].Operator)
	}

	bare, err := parseFacts(factList{"datacenter"})
	if err != nil {
		t.Fatalf("bare key: %v", err)
	}
	if len(bare.Requirements) != 1 || bare.Requirements[0].Operator != types.OperatorExists {
		t.Errorf("bare key = %+v, want an exists requirement", bare.Requirements)
	}
}

func TestFunctionArgs(t *testing.T) {

	if got := functionArgs("command", []string{"echo", "hi"}); got["command"] != "echo hi" {
		t.Errorf("command args = %v, want command 'echo hi'", got)
	}
	if got := functionArgs("package", []string{"traefik"}); got["name"] != "traefik" {
		t.Errorf("package args = %v, want name traefik", got)
	}
	if got := functionArgs("package", []string{"traefik", "absent"}); got["ensure"] != "absent" {
		t.Errorf("package args = %v, want ensure absent", got)
	}
	if got := functionArgs("ping", nil); len(got) != 0 {
		t.Errorf("ping args = %v, want empty", got)
	}
	if got := functionArgs("service", []string{"traefik", "stopped"}); got["name"] != "traefik" || got["ensure"] != "stopped" {
		t.Errorf("service args = %v, want name traefik ensure stopped", got)
	}
	if got := functionArgs("file", []string{"/etc/motd"}); got["path"] != "/etc/motd" {
		t.Errorf("file args = %v, want path /etc/motd", got)
	}
}
