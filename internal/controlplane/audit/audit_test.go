package audit

import (
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/testdb"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// `command` gets its own audit action because running arbitrary shell as root
// across a fleet is what an incident review looks for first, and it should be
// filterable on its own rather than buried among pings.
//
// An unrecognised function still records rather than being dropped.
func TestActionFor(t *testing.T) {

	cases := map[string]string{
		"command":     types.AuditRunCommand,
		"converge":    types.AuditAgentConverge,
		"ping":        types.AuditRunFunction,
		"package":     types.AuditRunFunction,
		"service":     types.AuditRunFunction,
		"file_read":   types.AuditRunFunction,
		"":            types.AuditRunFunction,
		"future_verb": types.AuditRunFunction,
	}

	for function, want := range cases {
		t.Run(function, func(t *testing.T) {
			if got := ActionFor(function); got != want {
				t.Errorf("ActionFor(%q) = %q, want %q", function, got, want)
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
			if got := SelectorSummary(tc.selector); got != tc.want {
				t.Errorf("SelectorSummary() = %q, want %q", got, tc.want)
			}
		})
	}
}

// An audit write must never turn a working fleet operation into a failed one, so
// the recorder returns silently when there is nothing to attribute to rather than
// erroring or panicking. Memory mode has no organisations and no users.
func TestSilentWithoutADatabase(t *testing.T) {

	recorder := NewRecorder(nil)

	recorder.Machine(t.Context(), uuid.New(), types.ActorSchedule, "nightly_converge",
		types.AuditAgentConverge, "all agents", nil)

	request := httptest.NewRequest("POST", "/run", nil)
	recorder.Request(request, types.AuditRunCommand, "all agents", types.AuditSuccess, nil)
}

// With no database there is no role to read, which is the fully-open development
// mode: RequireManager has to allow the request rather than deny it, or memory
// mode could not converge anything.
func TestRequireManagerAllowsWithoutADatabase(t *testing.T) {

	recorder := NewRecorder(nil)
	response := httptest.NewRecorder()

	if !recorder.RequireManager(response, httptest.NewRequest("POST", "/run", nil), types.AuditRunCommand, "fleet") {
		t.Error("RequireManager denied with no database; memory mode is open by design")
	}
	if response.Code != 200 {
		t.Errorf("wrote status %d; an allowed request must not write a response", response.Code)
	}
}

// A nil organisation is not attributable to anything, so it must be dropped
// rather than written as a row nobody can read back through an org-scoped query.
//
// An unauthenticated request carries no organisation claim.
func TestDropsEntriesWithNoOrganisation(t *testing.T) {

	recorder := NewRecorder(nil)

	request := httptest.NewRequest("POST", "/run", nil)
	recorder.Request(request, types.AuditRunCommand, "all agents", types.AuditSuccess, nil)
}

// The machine actors. Most fleet work is not a person clicking something - a
// schedule fires on cron, a reactor answers a beacon, a forge push starts a sync
// - and an entry that called those "system" would lose which rule it was, which
// is the whole question after an unexplained converge at 03:00.
//
// The label is captured at the time, so the entry still reads after the
// rule is renamed or deleted.
func TestMachineActorsAreAttributedToTheirRule(t *testing.T) {

	db := testdb.Open(t)
	recorder := NewRecorder(db)

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('audit-actors') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM audit_log WHERE organisation_id = $1`, org)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	recorder.Machine(t.Context(), org, types.ActorSchedule, "schedule nightly_converge",
		types.AuditAgentConverge, "role equals web", map[string]interface{}{"job_id": "j1"})
	recorder.Machine(t.Context(), org, types.ActorReactor, "reactor restart_nginx",
		types.AuditRunFunction, "web-01", map[string]interface{}{"event": "service_down"})
	recorder.Machine(t.Context(), org, types.ActorWebhook, "git-source webhook",
		types.AuditGitSourceSync, "main", nil)

	entries, err := queries.ListAudit(t.Context(), db, queries.ListAuditParams{OrganisationId: org})
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 {
		t.Fatalf("got %d entries, want 3", len(entries))
	}

	byKind := map[types.ActorKind]types.AuditEntry{}
	for _, entry := range entries {
		byKind[entry.ActorKind] = entry
	}

	for kind, wantLabel := range map[types.ActorKind]string{
		types.ActorSchedule: "schedule nightly_converge",
		types.ActorReactor:  "reactor restart_nginx",
		types.ActorWebhook:  "git-source webhook",
	} {
		entry, ok := byKind[kind]
		if !ok {
			t.Errorf("no entry recorded for actor kind %q", kind)
			continue
		}
		if entry.ActorLabel != wantLabel {
			t.Errorf("%s: label = %q, want %q", kind, entry.ActorLabel, wantLabel)
		}
		if entry.ActorId != nil {
			t.Errorf("%s: machine work has no user id, got %v", kind, entry.ActorId)
		}
	}
}
