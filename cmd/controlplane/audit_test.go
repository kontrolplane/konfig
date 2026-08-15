package main

import (
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// `command` gets its own audit action because running arbitrary shell as root
// across a fleet is what an incident review looks for first, and it should be
// filterable on its own rather than buried among pings.
func TestAuditActionFor(t *testing.T) {

	cases := map[string]string{
		"command":   types.AuditRunCommand,
		"converge":  types.AuditAgentConverge,
		"ping":      types.AuditRunFunction,
		"package":   types.AuditRunFunction,
		"service":   types.AuditRunFunction,
		"file_read": types.AuditRunFunction,
		// An unrecognised function still records rather than being dropped.
		"":            types.AuditRunFunction,
		"future_verb": types.AuditRunFunction,
	}

	for function, want := range cases {
		t.Run(function, func(t *testing.T) {
			if got := auditActionFor(function); got != want {
				t.Errorf("auditActionFor(%q) = %q, want %q", function, got, want)
			}
		})
	}
}

// The audit target has to read as the thing an operator recognises, because it is
// the column they scan. An empty selector is the whole fleet, which is worth
// saying in words rather than leaving blank next to a fleet-wide command.
func TestSelectorSummary(t *testing.T) {

	cases := []struct {
		name     string
		selector types.Selector
		want     string
	}{
		{
			name:     "empty means everything",
			selector: types.Selector{},
			want:     "all agents",
		},
		{
			name: "one equality",
			selector: types.Selector{Requirements: []types.Requirement{
				{Fact: "role", Operator: "equals", Value: "web"},
			}},
			want: "role equals web",
		},
		{
			name: "requirements are ANDed, so they read comma-separated",
			selector: types.Selector{Requirements: []types.Requirement{
				{Fact: "role", Operator: "equals", Value: "web"},
				{Fact: "environment", Operator: "not_equals", Value: "prod"},
			}},
			want: "role equals web, environment not_equals prod",
		},
		{
			name: "a set operator renders its values",
			selector: types.Selector{Requirements: []types.Requirement{
				{Fact: "environment", Operator: "in", Values: []string{"prod", "staging"}},
			}},
			want: "environment in [prod,staging]",
		},
		{
			name: "exists carries no value",
			selector: types.Selector{Requirements: []types.Requirement{
				{Fact: "gpu", Operator: "exists"},
			}},
			want: "gpu exists",
		},
		{
			name: "values win over a stray single value",
			selector: types.Selector{Requirements: []types.Requirement{
				{Fact: "role", Operator: "in", Value: "ignored", Values: []string{"web", "api"}},
			}},
			want: "role in [web,api]",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := selectorSummary(tc.selector); got != tc.want {
				t.Errorf("selectorSummary() = %q, want %q", got, tc.want)
			}
		})
	}
}

// An audit write must never turn a working fleet operation into a failed one, so
// the helpers return silently when there is nothing to attribute to rather than
// erroring or panicking. Memory mode has no organisations and no users.
func TestAuditIsSilentWithoutAuth(t *testing.T) {

	cp := &Controlplane{}

	// authDB is nil, so none of these may touch a database or panic.
	cp.audit(queries.RecordAuditParams{
		OrganisationId: uuid.New(),
		ActorKind:      types.ActorUser,
		Action:         types.AuditRunCommand,
	})

	cp.auditMachine(uuid.New(), types.ActorSchedule, "nightly_converge",
		types.AuditAgentConverge, "all agents", nil)

	request := httptest.NewRequest("POST", "/run", nil)
	cp.auditRequest(request, types.AuditRunCommand, "all agents", types.AuditSuccess, nil)
}

// A nil organisation is not attributable to anything, so it must be dropped
// rather than written as a row nobody can read back through an org-scoped query.
func TestAuditDropsEntriesWithNoOrganisation(t *testing.T) {

	cp := &Controlplane{}
	cp.audit(queries.RecordAuditParams{
		ActorKind: types.ActorUser,
		Action:    types.AuditRunCommand,
	})

	// An unauthenticated request carries no organisation claim either.
	request := httptest.NewRequest("POST", "/run", nil)
	cp.auditRequest(request, types.AuditRunCommand, "all agents", types.AuditSuccess, nil)
}
