package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The filters arrive as free text in a query string and end up as SQL
// parameters, so the two that are parsed rather than passed through have to be
// rejected on the spot. Accepting a malformed actor or timestamp would silently
// widen the read to the whole organisation, which is the opposite of what a
// narrowed review asked for.
func TestListAuditRejectsMalformedFilters(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_audit_filters_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	cases := []struct {
		name  string
		query string
		want  int
	}{
		{"actor is not a uuid", "?actor=someone", http.StatusBadRequest},
		{"since is not rfc3339", "?since=yesterday", http.StatusBadRequest},
		{"since is a date only", "?since=2026-01-01", http.StatusBadRequest},
		{"empty actor is no filter", "?actor=", http.StatusOK},
		{"empty since is no filter", "?since=", http.StatusOK},
		{"a real actor", "?actor=" + ownerId.String(), http.StatusOK},
		// UTC, so the offset carries no "+" - an unencoded one arrives as a space
		// and is refused, which is the query string's doing rather than the
		// handler's.
		{"a real timestamp", "?since=" + time.Now().UTC().Add(-time.Hour).Format(time.RFC3339), http.StatusOK},
		// Paging values are clamped by the query rather than refused: a bad
		// ?limit should not fail an incident review over a typo in a URL.
		{"nonsense limit", "?limit=abc", http.StatusOK},
		{"negative offset", "?offset=-10", http.StatusOK},
		{"huge limit", "?limit=100000", http.StatusOK},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			recorder := httptest.NewRecorder()
			ListAudit(db)(recorder, requestAs(ownerId, http.MethodGet, "/audit"+tc.query, nil))

			if recorder.Code != tc.want {
				t.Errorf("status = %d, want %d: %q", recorder.Code, tc.want, recorder.Body.String())
			}
		})
	}
}

// The audit log names who ran what across the fleet - a record of colleagues'
// actions - and it is org-scoped in SQL so no filter can widen it. The total has
// to describe the same filter the page ran with, or a review narrowed to one
// action is told how many entries it is not looking at and pages into nothing.
func TestListAuditIsScopedAndFiltered(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_audit_read_test")

	acme := newOrganisation(t, db, "acme")
	acmeOwner := newUser(t, db, acme, "owner@acme.example", types.RoleOwner)
	acmeAdmin := newUser(t, db, acme, "admin@acme.example", types.RoleAdmin)

	globex := newOrganisation(t, db, "globex")
	globexOwner := newUser(t, db, globex, "owner@globex.example", types.RoleOwner)

	record := func(organisationId uuid.UUID, actorId uuid.UUID, action string) {
		t.Helper()

		err := queries.RecordAudit(t.Context(), db, queries.RecordAuditParams{
			OrganisationId: organisationId,
			ActorKind:      types.ActorUser,
			ActorId:        &actorId,
			ActorLabel:     "someone",
			Action:         action,
			Outcome:        types.AuditSuccess,
		})
		if err != nil {
			t.Fatal(err)
		}
	}

	record(acme, acmeOwner, "run.command")
	record(acme, acmeOwner, "run.command")
	record(acme, acmeAdmin, "value.reveal")
	record(globex, globexOwner, "run.command")

	read := func(caller uuid.UUID, query string) (entries []types.AuditEntry, total int) {
		t.Helper()

		recorder := httptest.NewRecorder()
		ListAudit(db)(recorder, requestAs(caller, http.MethodGet, "/audit"+query, nil))

		if recorder.Code != http.StatusOK {
			t.Fatalf("%s: status = %d: %q", query, recorder.Code, recorder.Body.String())
		}

		var envelope struct {
			Entries []types.AuditEntry `json:"entries"`
			Total   int                `json:"total"`
		}
		decodeJSON(t, recorder, &envelope)

		return envelope.Entries, envelope.Total
	}

	entries, total := read(acmeOwner, "")
	if total != 3 {
		t.Errorf("total = %d, want the organisation's 3 entries and none of the neighbour's", total)
	}
	if len(entries) != 3 {
		t.Errorf("%d entries returned, want 3", len(entries))
	}
	for _, entry := range entries {
		if entry.OrganisationId != acme {
			t.Errorf("an entry from organisation %v leaked into the read", entry.OrganisationId)
		}
	}

	// Newest first, which is what an incident review reads.
	if len(entries) == 3 && entries[0].CreatedAt.Before(entries[2].CreatedAt) {
		t.Error("entries are oldest first; a review opens on the wrong end of the log")
	}

	byAction, total := read(acmeOwner, "?action=run.command")
	if total != 2 {
		t.Errorf("filtered total = %d, want 2; the total must describe the filter, not the organisation", total)
	}
	for _, entry := range byAction {
		if entry.Action != "run.command" {
			t.Errorf("action filter returned %q", entry.Action)
		}
	}

	byActor, total := read(acmeOwner, "?actor="+acmeAdmin.String())
	if total != 1 || len(byActor) != 1 {
		t.Errorf("actor filter returned %d entries with total %d, want 1", len(byActor), total)
	}

	// A future `since` matches nothing, and an empty log still encodes as a JSON
	// array inside the envelope rather than a null.
	future, total := read(acmeOwner, "?since="+time.Now().UTC().Add(time.Hour).Format(time.RFC3339))
	if total != 0 || len(future) != 0 {
		t.Errorf("a future since returned %d entries with total %d", len(future), total)
	}

	// The neighbouring tenant sees only its own entry, whatever it filters on.
	theirs, total := read(globexOwner, "?action=run.command")
	if total != 1 || len(theirs) != 1 {
		t.Fatalf("the neighbouring tenant sees %d entries with total %d", len(theirs), total)
	}
	if theirs[0].OrganisationId != globex {
		t.Error("a neighbouring tenant read another organisation's audit entry")
	}
}

// An empty log is the state of a fresh organisation, and the envelope has to
// hold an array there too - the console renders the table without a guard.
func TestListAuditAnswersAnEmptyArray(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_audit_empty_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	recorder := httptest.NewRecorder()
	ListAudit(db)(recorder, requestAs(ownerId, http.MethodGet, "/audit", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d: %q", recorder.Code, recorder.Body.String())
	}

	var envelope map[string]any
	decodeJSON(t, recorder, &envelope)

	entries, ok := envelope["entries"].([]any)
	if !ok {
		t.Fatalf("entries = %v, want an array; a null crashes the console", envelope["entries"])
	}
	if len(entries) != 0 {
		t.Errorf("%d entries in an empty organisation", len(entries))
	}
	if envelope["total"] != float64(0) {
		t.Errorf("total = %v, want 0", envelope["total"])
	}
}
