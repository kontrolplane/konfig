package controlplane

import (
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/storage"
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

// The machine actors. Most fleet work is not a person clicking something - a
// schedule fires on cron, a reactor answers a beacon, a forge push starts a sync
// - and an entry that called those "system" would lose which rule it was, which
// is the whole question after an unexplained converge at 03:00.
func TestMachineActorsAreAttributedToTheirRule(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewMemory(), nil)
	cp.authDB = db

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('audit-actors') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM audit_log WHERE organisation_id = $1`, org)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	cp.auditMachine(org, types.ActorSchedule, "schedule nightly_converge",
		types.AuditAgentConverge, "role equals web", map[string]interface{}{"job_id": "j1"})
	cp.auditMachine(org, types.ActorReactor, "reactor restart_nginx",
		types.AuditRunFunction, "web-01", map[string]interface{}{"event": "service_down"})
	cp.auditMachine(org, types.ActorWebhook, "git-source webhook",
		types.AuditGitSourceSync, "main", nil)

	entries, err := queries.ListAudit(db, queries.ListAuditParams{OrganisationId: org})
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
		// The label is captured at the time, so the entry still reads after the
		// rule is renamed or deleted.
		if entry.ActorLabel != wantLabel {
			t.Errorf("%s: label = %q, want %q", kind, entry.ActorLabel, wantLabel)
		}
		if entry.ActorId != nil {
			t.Errorf("%s: machine work has no user id, got %v", kind, entry.ActorId)
		}
	}
}

// A secret that will not open leaves the marker on the host: fail-closed, and
// until now visible only in a log line. The key and the reason are recorded; the
// marker is not, since a file:// path is a filesystem layout.
func TestRevealFailureIsAudited(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewMemory(), nil)
	cp.authDB = db

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('audit-reveal') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM audit_log WHERE organisation_id = $1`, org)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	agent := &types.Agent{Id: "web-01", OrganisationId: org}
	// env:// with no allow-list configured: refused, so the marker stays.
	merged := map[string]string{"db_password": "env://APP_DB_PASSWORD"}
	cp.revealSecrets(agent, merged)

	if merged["db_password"] != "env://APP_DB_PASSWORD" {
		t.Errorf("an unresolvable secret must be left as its marker, got %q", merged["db_password"])
	}

	entries, err := queries.ListAudit(db, queries.ListAuditParams{OrganisationId: org, Action: types.AuditSecretsReveal})
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("got %d reveal entries, want 1", len(entries))
	}
	if entries[0].Outcome != types.AuditFailure {
		t.Errorf("outcome = %q, want failure", entries[0].Outcome)
	}
	if entries[0].Target != "web-01" {
		t.Errorf("target = %q, want the agent", entries[0].Target)
	}
	// The value key, never the value or the marker.
	if detail, _ := entries[0].Detail["value_key"].(string); detail != "db_password" {
		t.Errorf("detail = %v, want the value key", entries[0].Detail)
	}
}
