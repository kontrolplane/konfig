package handlers

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The single-resource reads - orchestrations, reactors, schedules - all follow
// the same three steps: authenticate, parse the id, read it scoped. A malformed
// id has to be refused at step two, because a uuid column handed a non-uuid
// string is a driver error, and that surfaces as a 500 rather than the 400 a
// mistyped URL deserves. These handlers are written by copy, so the table covers
// all three rather than trusting that the next one was copied correctly.
func TestSingleResourceReadsRejectMalformedIds(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_resource_ids_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	handlers := map[string]func(*sql.DB) http.HandlerFunc{
		"GetOrchestration": GetOrchestration,
		"GetReactor":       GetReactor,
		"GetSchedule":      GetSchedule,
	}

	for name, handler := range handlers {
		for _, id := range []string{"not-a-uuid", "", "1234", "00000000-0000-0000-0000-00000000000"} {
			t.Run(name+" "+id, func(t *testing.T) {

				request := withVars(requestAs(ownerId, http.MethodGet, "/resource/x", nil), map[string]string{"id": id})
				recorder := httptest.NewRecorder()

				handler(db)(recorder, request)

				if recorder.Code != http.StatusBadRequest {
					t.Errorf("status = %d, want 400: %q", recorder.Code, recorder.Body.String())
				}
			})
		}
	}
}

// The positive side of the same three reads: a well-formed id for a row in the
// caller's organisation comes back with the row rather than a 404, so the 404s
// asserted elsewhere are scoping rather than a handler that never finds
// anything. The name is checked because it is what the console's detail page
// renders, and it is the field that would come back empty if the scan drifted
// out of step with the column list.
func TestSingleResourceReadsReturnTheRow(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_resource_reads_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	orchestrationId, err := queries.CreateOrchestration(t.Context(), db, queries.CreateOrchestrationParams{OrganisationId: organisationId, Name: "rollout"})
	if err != nil {
		t.Fatal(err)
	}
	reactorId, err := queries.CreateReactor(t.Context(), db, queries.CreateReactorParams{OrganisationId: organisationId, Name: "notify", Category: "task", Event: "failed", Action: "webhook"})
	if err != nil {
		t.Fatal(err)
	}
	scheduleId, err := queries.CreateSchedule(t.Context(), db, queries.CreateScheduleParams{OrganisationId: organisationId, Name: "nightly", Cron: "0 0 * * *", Kind: "orchestration"})
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name    string
		id      string
		want    string
		handler func(*sql.DB) http.HandlerFunc
	}{
		{"orchestration", orchestrationId.String(), "rollout", GetOrchestration},
		{"reactor", reactorId.String(), "notify", GetReactor},
		{"schedule", scheduleId.String(), "nightly", GetSchedule},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			request := withVars(requestAs(ownerId, http.MethodGet, "/resource/x", nil), map[string]string{"id": tc.id})
			recorder := httptest.NewRecorder()

			tc.handler(db)(recorder, request)

			if recorder.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
			}

			var row map[string]any
			decodeJSON(t, recorder, &row)
			if row["id"] != tc.id {
				t.Errorf("id = %v, want %v", row["id"], tc.id)
			}
			if row["name"] != tc.want {
				t.Errorf("name = %v, want %q", row["name"], tc.want)
			}
		})
	}
}
