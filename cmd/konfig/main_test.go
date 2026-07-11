package main

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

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

	if _, err := parseFacts(factList{"bogus"}); err == nil {
		t.Error("fact without an = should error")
	}
}

func TestFunctionArgs(t *testing.T) {

	if got := functionArgs("command", []string{"echo", "hi"}); got["command"] != "echo hi" {
		t.Errorf("command args = %v, want command 'echo hi'", got)
	}
	if got := functionArgs("package", []string{"nginx"}); got["name"] != "nginx" {
		t.Errorf("package args = %v, want name nginx", got)
	}
	if got := functionArgs("package", []string{"nginx", "absent"}); got["ensure"] != "absent" {
		t.Errorf("package args = %v, want ensure absent", got)
	}
	if got := functionArgs("ping", nil); len(got) != 0 {
		t.Errorf("ping args = %v, want empty", got)
	}
	if got := functionArgs("service", []string{"nginx", "stopped"}); got["name"] != "nginx" || got["ensure"] != "stopped" {
		t.Errorf("service args = %v, want name nginx ensure stopped", got)
	}
	if got := functionArgs("file", []string{"/etc/motd"}); got["path"] != "/etc/motd" {
		t.Errorf("file args = %v, want path /etc/motd", got)
	}
}

func TestResolveFormat(t *testing.T) {
	cases := map[string]string{
		"config.hcl":  "hcl",
		"config.yaml": "yaml",
		"config.yml":  "yaml",
		"config.txt":  "",
	}
	for file, want := range cases {
		if got := resolveFormat("", file); got != want {
			t.Errorf("resolveFormat(%q) = %q, want %q", file, got, want)
		}
	}
	if got := resolveFormat("hcl", "config.yaml"); got != "hcl" {
		t.Errorf("explicit format should win, got %q", got)
	}
}
