package queries

import (
	"database/sql"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// auditOrg inserts an organisation and returns its id, so a test can prove that a
// read of one organisation's log cannot reach another's.
func auditOrg(t *testing.T, db *sql.DB, name string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ($1) RETURNING id`, name).Scan(&id); err != nil {
		t.Fatalf("inserting organisation %s: %v", name, err)
	}
	return id
}

// A recorded action must come back with every field intact. The audit log is
// evidence, so a lossy round-trip is the whole feature failing quietly.
//
// actor_id references users(id), so a bare uuid would violate the FK; the
// label is what makes a machine or deleted-user entry still readable.
func TestRecordAndListAudit(t *testing.T) {

	db := testDB(t, "konfig_queries_audit_test")
	org := auditOrg(t, db, "acme")

	if err := RecordAudit(t.Context(), db, RecordAuditParams{
		OrganisationId: org,
		ActorKind:      types.ActorUser,
		ActorLabel:     "ops@example.com",
		Action:         types.AuditRunCommand,
		Target:         "role equals web",
		Detail:         map[string]interface{}{"job_id": "j-1", "targets": 12},
		Outcome:        types.AuditSuccess,
	}); err != nil {
		t.Fatalf("recording: %v", err)
	}

	entries, err := ListAudit(t.Context(), db, ListAuditParams{OrganisationId: org})
	if err != nil {
		t.Fatalf("listing: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected 1 entry, got %d", len(entries))
	}

	entry := entries[0]
	if entry.Action != types.AuditRunCommand {
		t.Errorf("action = %q", entry.Action)
	}
	if entry.Target != "role equals web" {
		t.Errorf("target = %q", entry.Target)
	}
	if entry.ActorKind != types.ActorUser {
		t.Errorf("actor kind = %q", entry.ActorKind)
	}
	if entry.ActorLabel != "ops@example.com" {
		t.Errorf("actor label = %q", entry.ActorLabel)
	}
	if entry.Outcome != types.AuditSuccess {
		t.Errorf("outcome = %q", entry.Outcome)
	}
	if entry.Detail["job_id"] != "j-1" {
		t.Errorf("detail did not round-trip: %#v", entry.Detail)
	}
	if entry.CreatedAt.IsZero() {
		t.Error("created_at was not set by the database default")
	}
}

// The isolation property that matters most: an audit log names colleagues'
// actions, so a read must never cross an organisation boundary. Scoped in SQL
// rather than filtered afterwards, so a caller cannot widen it by omitting a check.
func TestListAuditIsOrganisationScoped(t *testing.T) {

	db := testDB(t, "konfig_queries_audit_scope_test")
	mine := auditOrg(t, db, "mine")
	theirs := auditOrg(t, db, "theirs")

	for _, org := range []uuid.UUID{mine, theirs} {
		if err := RecordAudit(t.Context(), db, RecordAuditParams{
			OrganisationId: org,
			ActorKind:      types.ActorUser,
			Action:         types.AuditAgentDelete,
			Target:         "web-01",
			Outcome:        types.AuditSuccess,
		}); err != nil {
			t.Fatal(err)
		}
	}

	entries, err := ListAudit(t.Context(), db, ListAuditParams{OrganisationId: mine})
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected only this organisation's entry, got %d", len(entries))
	}
	if entries[0].OrganisationId != mine {
		t.Errorf("read another organisation's entry: %s", entries[0].OrganisationId)
	}

	total, err := CountAudit(t.Context(), db, ListAuditParams{OrganisationId: mine})
	if err != nil {
		t.Fatal(err)
	}
	if total != 1 {
		t.Errorf("count = %d, want 1 (counts must be scoped too)", total)
	}
}

// Newest first, because an incident review starts at the most recent action.
//
// now() is per-statement, so without a gap the three rows can share a
// timestamp and the order becomes undefined.
func TestListAuditOrdersNewestFirst(t *testing.T) {

	db := testDB(t, "konfig_queries_audit_order_test")
	org := auditOrg(t, db, "acme")

	for _, target := range []string{"first", "second", "third"} {
		if err := RecordAudit(t.Context(), db, RecordAuditParams{
			OrganisationId: org,
			ActorKind:      types.ActorUser,
			Action:         types.AuditRunCommand,
			Target:         target,
			Outcome:        types.AuditSuccess,
		}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Millisecond)
	}

	entries, err := ListAudit(t.Context(), db, ListAuditParams{OrganisationId: org})
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 {
		t.Fatalf("expected 3 entries, got %d", len(entries))
	}
	if entries[0].Target != "third" || entries[2].Target != "first" {
		t.Errorf("wrong order: %q, %q, %q", entries[0].Target, entries[1].Target, entries[2].Target)
	}
}

// The filters an incident actually uses: one action, and everything since a time.
//
// A bad ?limit should never fail an incident review.
func TestListAuditFilters(t *testing.T) {

	db := testDB(t, "konfig_queries_audit_filter_test")
	org := auditOrg(t, db, "acme")

	for _, action := range []string{types.AuditRunCommand, types.AuditAgentDelete, types.AuditRunCommand} {
		if err := RecordAudit(t.Context(), db, RecordAuditParams{
			OrganisationId: org,
			ActorKind:      types.ActorUser,
			Action:         action,
			Outcome:        types.AuditSuccess,
		}); err != nil {
			t.Fatal(err)
		}
	}

	t.Run("by action", func(t *testing.T) {
		entries, err := ListAudit(t.Context(), db, ListAuditParams{OrganisationId: org, Action: types.AuditRunCommand})
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 2 {
			t.Fatalf("expected 2 run.command entries, got %d", len(entries))
		}
		for _, entry := range entries {
			if entry.Action != types.AuditRunCommand {
				t.Errorf("filter leaked %q", entry.Action)
			}
		}
	})

	t.Run("since the future returns nothing", func(t *testing.T) {
		entries, err := ListAudit(t.Context(), db, ListAuditParams{
			OrganisationId: org,
			Since:          time.Now().Add(time.Hour),
		})
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 0 {
			t.Errorf("expected no entries, got %d", len(entries))
		}
	})

	t.Run("since the past returns all", func(t *testing.T) {
		entries, err := ListAudit(t.Context(), db, ListAuditParams{
			OrganisationId: org,
			Since:          time.Now().Add(-time.Hour),
		})
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 3 {
			t.Errorf("expected 3 entries, got %d", len(entries))
		}
	})

	t.Run("limit is honoured and paging advances", func(t *testing.T) {
		first, err := ListAudit(t.Context(), db, ListAuditParams{OrganisationId: org, Limit: 2})
		if err != nil {
			t.Fatal(err)
		}
		if len(first) != 2 {
			t.Fatalf("expected 2, got %d", len(first))
		}
		second, err := ListAudit(t.Context(), db, ListAuditParams{OrganisationId: org, Limit: 2, Offset: 2})
		if err != nil {
			t.Fatal(err)
		}
		if len(second) != 1 {
			t.Fatalf("expected 1 on the second page, got %d", len(second))
		}
		if second[0].Id == first[0].Id {
			t.Error("the second page repeated the first")
		}
	})

	t.Run("an absurd limit is clamped, not rejected", func(t *testing.T) {
		if _, err := ListAudit(t.Context(), db, ListAuditParams{OrganisationId: org, Limit: 1_000_000, Offset: -5}); err != nil {
			t.Errorf("expected clamping, got %v", err)
		}
	})
}

// Machine-triggered work is most of what a fleet does, so a schedule or reactor
// firing has to record without a user id rather than being dropped.
func TestRecordAuditMachineActor(t *testing.T) {

	db := testDB(t, "konfig_queries_audit_machine_test")
	org := auditOrg(t, db, "acme")

	if err := RecordAudit(t.Context(), db, RecordAuditParams{
		OrganisationId: org,
		ActorKind:      types.ActorSchedule,
		ActorLabel:     "nightly_converge",
		Action:         types.AuditAgentConverge,
		Target:         "all agents",
		Outcome:        types.AuditSuccess,
	}); err != nil {
		t.Fatalf("recording a machine actor: %v", err)
	}

	entries, err := ListAudit(t.Context(), db, ListAuditParams{OrganisationId: org})
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected 1 entry, got %d", len(entries))
	}
	if entries[0].ActorId != nil {
		t.Error("a machine actor must not carry a user id")
	}
	if entries[0].ActorKind != types.ActorSchedule || entries[0].ActorLabel != "nightly_converge" {
		t.Errorf("actor = %q/%q", entries[0].ActorKind, entries[0].ActorLabel)
	}
}

// An unattributable entry is worse than none: it would sit in a table read back
// through an org-scoped query that can never return it.
func TestRecordAuditRejectsIncompleteEntries(t *testing.T) {

	db := testDB(t, "konfig_queries_audit_reject_test")
	org := auditOrg(t, db, "acme")

	cases := map[string]RecordAuditParams{
		"no organisation": {ActorKind: types.ActorUser, Action: types.AuditRunCommand},
		"no actor kind":   {OrganisationId: org, Action: types.AuditRunCommand},
		"no action":       {OrganisationId: org, ActorKind: types.ActorUser},
	}

	for name, args := range cases {
		t.Run(name, func(t *testing.T) {
			if err := RecordAudit(t.Context(), db, args); err == nil {
				t.Error("expected an error")
			}
		})
	}
}

// Outcome defaults to success so a call site that only records the happy path
// cannot leave the column empty and make every entry look ambiguous.
func TestRecordAuditDefaultsOutcome(t *testing.T) {

	db := testDB(t, "konfig_queries_audit_outcome_test")
	org := auditOrg(t, db, "acme")

	if err := RecordAudit(t.Context(), db, RecordAuditParams{
		OrganisationId: org,
		ActorKind:      types.ActorSystem,
		Action:         types.AuditGitSourceSync,
	}); err != nil {
		t.Fatal(err)
	}

	entries, err := ListAudit(t.Context(), db, ListAuditParams{OrganisationId: org})
	if err != nil {
		t.Fatal(err)
	}
	if entries[0].Outcome != types.AuditSuccess {
		t.Errorf("outcome = %q, want the success default", entries[0].Outcome)
	}
}

// The count has to answer for the same rows the list returned. It counted the
// whole organisation before, so a review narrowed to one action got a page of
// that action under a total counting everything else as well: the pager offered
// pages that came back empty, and the number on screen answered a question
// nobody had asked.
//
// And unfiltered still counts everything, so the fix did not narrow the
// default read.
func TestCountAuditAppliesTheSameFilters(t *testing.T) {

	db := testDB(t, "konfig_queries_audit_count_filter_test")
	org := auditOrg(t, db, "acme")

	for _, action := range []string{
		types.AuditRunCommand, types.AuditRunCommand, types.AuditRunFunction, types.AuditGitSourceSync,
	} {
		if err := RecordAudit(t.Context(), db, RecordAuditParams{
			OrganisationId: org,
			ActorKind:      types.ActorUser,
			Action:         action,
		}); err != nil {
			t.Fatal(err)
		}
	}

	filtered := ListAuditParams{OrganisationId: org, Action: types.AuditRunCommand}

	entries, err := ListAudit(t.Context(), db, filtered)
	if err != nil {
		t.Fatal(err)
	}
	total, err := CountAudit(t.Context(), db, filtered)
	if err != nil {
		t.Fatal(err)
	}

	if len(entries) != 2 {
		t.Fatalf("filtered list returned %d entries, want 2", len(entries))
	}
	if total != 2 {
		t.Errorf("filtered count = %d, want 2: the total must describe the page being paged through, not the organisation", total)
	}

	all, err := CountAudit(t.Context(), db, ListAuditParams{OrganisationId: org})
	if err != nil {
		t.Fatal(err)
	}
	if all != 4 {
		t.Errorf("unfiltered count = %d, want 4", all)
	}
}
