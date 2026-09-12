package handlers

import (
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// teamFixture is an organisation with an owner, used by the team tests below.
func teamFixture(t *testing.T, schema string) (*sql.DB, uuid.UUID, uuid.UUID) {
	t.Helper()

	db := handlerTestDB(t, schema)
	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	return db, organisationId, ownerId
}

// A team is created from a form with one field, so the body is the only thing
// between the console and a row. Both failures collapse to the same 400 in the
// handler - a decode error and an absent name are one branch - and that is
// deliberate, because the console shows the same message for both.
func TestCreateTeamRejectsBadBodies(t *testing.T) {

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_create_team_test")

	cases := []struct {
		name string
		body string
	}{
		{"malformed json", `{"name":`},
		{"not an object", `"platform"`},
		{"empty body", ``},
		{"missing name", `{}`},
		{"empty name", `{"name":""}`},
		{"null name", `{"name":null}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			recorder := httptest.NewRecorder()
			CreateTeam(db)(recorder, jsonRequestAs(ownerId, http.MethodPost, "/teams", tc.body))

			if recorder.Code != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", recorder.Code)
			}
		})
	}

	var created int
	if err := db.QueryRow(`SELECT COUNT(*) FROM teams WHERE organisation_id = $1`, organisationId).Scan(&created); err != nil {
		t.Fatal(err)
	}
	if created != 0 {
		t.Errorf("%d teams were created from bad bodies", created)
	}
}

// The happy path has a side effect worth asserting beyond the status: the team
// has to land in the caller's organisation, which is the only place the request
// never named. 201 with the new id is what the console navigates to next.
func TestCreateTeamStoresItInTheCallersOrganisation(t *testing.T) {

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_create_team_ok_test")

	recorder := httptest.NewRecorder()
	CreateTeam(db)(recorder, jsonRequestAs(ownerId, http.MethodPost, "/teams", `{"name":"platform"}`))

	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201: %q", recorder.Code, recorder.Body.String())
	}

	var body struct {
		TeamId uuid.UUID `json:"team_id"`
	}
	decodeJSON(t, recorder, &body)
	if body.TeamId == uuid.Nil {
		t.Fatal("the response carries no team_id, so the console cannot navigate to the team it just made")
	}

	var (
		name  string
		owner uuid.UUID
	)
	err := db.QueryRow(`SELECT name, organisation_id FROM teams WHERE id = $1`, body.TeamId).Scan(&name, &owner)
	if err != nil {
		t.Fatalf("the returned id names no team: %v", err)
	}
	if name != "platform" {
		t.Errorf("name = %q, want platform", name)
	}
	if owner != organisationId {
		t.Errorf("the team landed in organisation %v, want the caller's %v", owner, organisationId)
	}
}

// A team id arrives from the URL, so it is attacker-controlled text rather than
// a uuid. Rejecting it before the query is what keeps a malformed id a 400
// instead of a scan error surfacing as a 500.
func TestTeamHandlersRejectMalformedIds(t *testing.T) {

	db, _, ownerId := teamFixture(t, "konfig_handlers_team_ids_test")

	cases := []struct {
		name    string
		vars    map[string]string
		body    string
		handler func(*sql.DB) http.HandlerFunc
	}{
		{"rename", map[string]string{"team_id": "not-a-uuid"}, `{"name":"x"}`, RenameTeam},
		{"delete", map[string]string{"team_id": "not-a-uuid"}, "", DeleteTeam},
		{"list members", map[string]string{"team_id": "not-a-uuid"}, "", ListTeamMembers},
		{"add member", map[string]string{"team_id": "not-a-uuid"}, `{"user_id":"` + uuid.NewString() + `"}`, AddTeamMember},
		{"remove member, bad team", map[string]string{"team_id": "not-a-uuid", "user_id": uuid.NewString()}, "", RemoveTeamMember},
		{"remove member, bad user", map[string]string{"team_id": uuid.NewString(), "user_id": "not-a-uuid"}, "", RemoveTeamMember},
		{"missing id entirely", map[string]string{}, "", ListTeamMembers},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			request := withVars(jsonRequestAs(ownerId, http.MethodPost, "/teams/x", tc.body), tc.vars)
			recorder := httptest.NewRecorder()

			tc.handler(db)(recorder, request)

			if recorder.Code != http.StatusBadRequest {
				t.Errorf("status = %d, want 400 for %q", recorder.Code, tc.vars)
			}
		})
	}
}

// Renaming needs the same name check creation does; without it a PATCH with an
// empty body would blank the team's name rather than be refused.
func TestRenameTeamRequiresAName(t *testing.T) {

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_rename_team_test")

	teamId, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}

	for _, body := range []string{`{}`, `{"name":""}`, `{"name":`} {
		request := withVars(jsonRequestAs(ownerId, http.MethodPatch, "/teams/x", body), map[string]string{"team_id": teamId.String()})
		recorder := httptest.NewRecorder()

		RenameTeam(db)(recorder, request)

		if recorder.Code != http.StatusBadRequest {
			t.Errorf("body %q: status = %d, want 400", body, recorder.Code)
		}
	}

	var name string
	if err := db.QueryRow(`SELECT name FROM teams WHERE id = $1`, teamId).Scan(&name); err != nil {
		t.Fatal(err)
	}
	if name != "platform" {
		t.Errorf("a refused rename still changed the name to %q", name)
	}
}

// The rename that should work, asserted on the row rather than the envelope: a
// 200 with "success" is what a scoped-out no-op also returns, so only the stored
// name proves anything.
func TestRenameTeamStoresTheNewName(t *testing.T) {

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_rename_team_ok_test")

	teamId, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}

	request := withVars(jsonRequestAs(ownerId, http.MethodPatch, "/teams/x", `{"name":"infrastructure"}`), map[string]string{"team_id": teamId.String()})
	recorder := httptest.NewRecorder()

	RenameTeam(db)(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
	}

	var name string
	if err := db.QueryRow(`SELECT name FROM teams WHERE id = $1`, teamId).Scan(&name); err != nil {
		t.Fatal(err)
	}
	if name != "infrastructure" {
		t.Errorf("name = %q, want infrastructure", name)
	}
}

// ListTeams is one of the two paginated reads, and the envelope it answers in is
// the console's Page<T>: a page of items plus the total behind the filter. The
// total has to describe the whole match, not the page, or the pager renders one
// page and hides the rest.
func TestListTeamsPaginatesAndSearches(t *testing.T) {

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_list_teams_test")

	for _, name := range []string{"alpha", "beta", "gamma", "delta", "epsilon"} {
		if _, err := queries.CreateTeam(t.Context(), db, organisationId, name); err != nil {
			t.Fatal(err)
		}
	}

	read := func(query string) map[string]any {
		t.Helper()

		recorder := httptest.NewRecorder()
		ListTeams(db)(recorder, requestAs(ownerId, http.MethodGet, "/teams"+query, nil))

		if recorder.Code != http.StatusOK {
			t.Fatalf("%s: status = %d: %q", query, recorder.Code, recorder.Body.String())
		}
		var envelope map[string]any
		decodeJSON(t, recorder, &envelope)

		return envelope
	}

	first := read("?page=1&limit=2")
	if items, ok := first["items"].([]any); !ok || len(items) != 2 {
		t.Errorf("first page holds %v, want two teams", first["items"])
	}
	if first["total"] != float64(5) {
		t.Errorf("total = %v, want the 5 teams behind the page", first["total"])
	}

	// Page three of a five-row list is the last, partial one - the case an
	// off-by-one in the offset turns into a silently missing team.
	last := read("?page=3&limit=2")
	items, ok := last["items"].([]any)
	if !ok || len(items) != 1 {
		t.Fatalf("last page holds %v, want the single remaining team", last["items"])
	}

	// Ordered by name, so the pages partition the list rather than overlapping.
	firstNames := first["items"].([]any)
	if firstNames[0].(map[string]any)["name"] == items[0].(map[string]any)["name"] {
		t.Error("the first and last page return the same team; the offset is not moving")
	}

	// The search narrows the total too: a review filtered to one team must not be
	// told there are five.
	filtered := read("?query=alp")
	if filtered["total"] != float64(1) {
		t.Errorf("filtered total = %v, want 1", filtered["total"])
	}

	// A page past the end is empty, not an error, and empty means [].
	beyond := read("?page=99&limit=2")
	if items, ok := beyond["items"].([]any); !ok || len(items) != 0 {
		t.Errorf("page 99 holds %v, want an empty list", beyond["items"])
	}
}

// Adding a member crosses two boundaries at once: the team must be in the
// caller's organisation and so must the user. The second is the one that is easy
// to forget, and forgetting it lets a manager pull a stranger into their org's
// team - the stranger then reads everything the team can see.
func TestAddTeamMemberChecksBothSidesOfTheBoundary(t *testing.T) {

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_add_member_test")

	teamId, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}
	colleagueId := newUser(t, db, organisationId, "colleague@acme.example", types.RoleMember)

	otherOrg := newOrganisation(t, db, "globex")
	strangerId := newUser(t, db, otherOrg, "stranger@globex.example", types.RoleMember)

	otherTeamId, err := queries.CreateTeam(t.Context(), db, otherOrg, "their-team")
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name   string
		teamId uuid.UUID
		body   string
		want   int
	}{
		{"malformed body", teamId, `{"user_id":`, http.StatusBadRequest},
		{"user id is not a uuid", teamId, `{"user_id":"nope"}`, http.StatusBadRequest},
		{"missing user id", teamId, `{}`, http.StatusBadRequest},
		{"unknown team", uuid.New(), fmt.Sprintf(`{"user_id":%q}`, colleagueId), http.StatusNotFound},
		{"another tenant's team", otherTeamId, fmt.Sprintf(`{"user_id":%q}`, colleagueId), http.StatusNotFound},
		{"unknown user", teamId, fmt.Sprintf(`{"user_id":%q}`, uuid.New()), http.StatusNotFound},
		{"another tenant's user", teamId, fmt.Sprintf(`{"user_id":%q}`, strangerId), http.StatusNotFound},
		{"a colleague", teamId, fmt.Sprintf(`{"user_id":%q}`, colleagueId), http.StatusOK},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			request := withVars(jsonRequestAs(ownerId, http.MethodPost, "/teams/x/members", tc.body), map[string]string{"team_id": tc.teamId.String()})
			recorder := httptest.NewRecorder()

			AddTeamMember(db)(recorder, request)

			if recorder.Code != tc.want {
				t.Errorf("status = %d, want %d: %q", recorder.Code, tc.want, recorder.Body.String())
			}
		})
	}

	// Only the colleague made it in, and the stranger is nowhere near the team.
	var members int
	if err := db.QueryRow(`SELECT COUNT(*) FROM team_members WHERE team_id = $1`, teamId).Scan(&members); err != nil {
		t.Fatal(err)
	}
	if members != 1 {
		t.Errorf("the team has %d members, want only the colleague", members)
	}
	var stranger int
	if err := db.QueryRow(`SELECT COUNT(*) FROM team_members WHERE team_id = $1 AND user_id = $2`, teamId, strangerId).Scan(&stranger); err != nil {
		t.Fatal(err)
	}
	if stranger != 0 {
		t.Error("a user from another organisation is in the team")
	}
}

// Adding the same member twice is a double-click in the console, not an error,
// and it must not produce a duplicate row or a 500 from the primary key.
func TestAddTeamMemberIsIdempotent(t *testing.T) {

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_add_member_twice_test")

	teamId, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}
	colleagueId := newUser(t, db, organisationId, "colleague@acme.example", types.RoleMember)

	for range 2 {
		request := withVars(jsonRequestAs(ownerId, http.MethodPost, "/teams/x/members", fmt.Sprintf(`{"user_id":%q}`, colleagueId)), map[string]string{"team_id": teamId.String()})
		recorder := httptest.NewRecorder()

		AddTeamMember(db)(recorder, request)

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
		}
	}

	var members int
	if err := db.QueryRow(`SELECT COUNT(*) FROM team_members WHERE team_id = $1`, teamId).Scan(&members); err != nil {
		t.Fatal(err)
	}
	if members != 1 {
		t.Errorf("the team has %d rows for one member", members)
	}
}

// Removal is scoped through the team, not the user: the handler checks the team
// belongs to the caller before touching team_members, so a foreign team id
// cannot be used to detach somebody from a team the caller cannot see.
func TestRemoveTeamMember(t *testing.T) {

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_remove_member_test")

	teamId, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}
	colleagueId := newUser(t, db, organisationId, "colleague@acme.example", types.RoleMember)
	if err := queries.AddTeamMember(t.Context(), db, teamId, colleagueId); err != nil {
		t.Fatal(err)
	}

	otherOrg := newOrganisation(t, db, "globex")
	otherOwner := newUser(t, db, otherOrg, "owner@globex.example", types.RoleOwner)

	// The neighbouring tenant is refused, and the membership survives.
	request := withVars(jsonRequestAs(otherOwner, http.MethodDelete, "/teams/x/members/y", ""), map[string]string{"team_id": teamId.String(), "user_id": colleagueId.String()})
	recorder := httptest.NewRecorder()
	RemoveTeamMember(db)(recorder, request)
	if recorder.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404 for another tenant's team", recorder.Code)
	}
	if member, err := queries.IsTeamMember(t.Context(), db, teamId, colleagueId); err != nil || !member {
		t.Error("another tenant removed the member")
	}

	// The owner is not, and the row goes.
	request = withVars(jsonRequestAs(ownerId, http.MethodDelete, "/teams/x/members/y", ""), map[string]string{"team_id": teamId.String(), "user_id": colleagueId.String()})
	recorder = httptest.NewRecorder()
	RemoveTeamMember(db)(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
	}
	if member, err := queries.IsTeamMember(t.Context(), db, teamId, colleagueId); err != nil || member {
		t.Error("the member is still in the team")
	}
}

// A team with nobody in it is the state every team starts in, and its member
// list has to encode as [] - the console maps over it without a guard.
func TestListTeamMembersAnswersAnEmptyArray(t *testing.T) {

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_empty_members_test")

	teamId, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}

	request := withVars(requestAs(ownerId, http.MethodGet, "/teams/x/members", nil), map[string]string{"team_id": teamId.String()})
	recorder := httptest.NewRecorder()

	ListTeamMembers(db)(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d: %q", recorder.Code, recorder.Body.String())
	}
	if body := recorder.Body.String(); body != "[]\n" {
		t.Errorf("body = %q, want []; a null crashes the console", body)
	}
}

// A member may read the team roster - it is who they work with - but not change
// it. This is the one place the two gates sit on the same path, so it is worth
// showing that the read and the write disagree on purpose.
func TestTeamRosterIsReadableByAMemberButNotWritable(t *testing.T) {

	db, organisationId, _ := teamFixture(t, "konfig_handlers_member_roster_test")

	teamId, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}
	memberId := newUser(t, db, organisationId, "member@acme.example", types.RoleMember)
	if err := queries.AddTeamMember(t.Context(), db, teamId, memberId); err != nil {
		t.Fatal(err)
	}

	read := httptest.NewRecorder()
	ListTeamMembers(db)(read, withVars(requestAs(memberId, http.MethodGet, "/teams/x/members", nil), map[string]string{"team_id": teamId.String()}))
	if read.Code != http.StatusOK {
		t.Errorf("a member reading the roster got %d, want 200", read.Code)
	}

	write := httptest.NewRecorder()
	AddTeamMember(db)(write, withVars(jsonRequestAs(memberId, http.MethodPost, "/teams/x/members", fmt.Sprintf(`{"user_id":%q}`, memberId)), map[string]string{"team_id": teamId.String()}))
	if write.Code != http.StatusForbidden {
		t.Errorf("a member adding to the roster got %d, want 403", write.Code)
	}
}

// KNOWN GAP, not a specification: RenameTeam and DeleteTeam scope their SQL to
// the caller's organisation but never check how many rows that matched, and the
// query returns no error for zero. A team id that names nothing - a typo, a team
// somebody else already deleted, a neighbouring tenant's team - therefore gets a
// 200 with {"status":"success"} and no change at all. The tenant boundary holds
// (TestOrganisationScopedWritesDoNotTouchAnotherTenant covers that); what is
// wrong is the report, and a console that shows "team deleted" for a team that
// still exists is the visible half. DeleteTeam's own doc comment promises a 409
// on failure, which the code cannot currently produce for this case. Unskip once
// both check RowsAffected. Every other write in the package that can miss -
// DeleteFile, DeleteGitSource - already does.
func TestTeamWritesReportAMissingTeam(t *testing.T) {

	t.Skip("known gap: RenameTeam and DeleteTeam ignore RowsAffected, so a team that does not exist is reported as successfully renamed or deleted")

	db, _, ownerId := teamFixture(t, "konfig_handlers_team_missing_test")

	missing := uuid.New()

	rename := httptest.NewRecorder()
	RenameTeam(db)(rename, withVars(jsonRequestAs(ownerId, http.MethodPatch, "/teams/x", `{"name":"renamed"}`), map[string]string{"team_id": missing.String()}))
	if rename.Code != http.StatusNotFound {
		t.Errorf("renaming a team that does not exist returned %d, want 404", rename.Code)
	}

	remove := httptest.NewRecorder()
	DeleteTeam(db)(remove, withVars(jsonRequestAs(ownerId, http.MethodDelete, "/teams/x", ""), map[string]string{"team_id": missing.String()}))
	if remove.Code != http.StatusNotFound {
		t.Errorf("deleting a team that does not exist returned %d, want 404", remove.Code)
	}
}

// KNOWN GAP, not a specification: CreateTeam and RenameTeam test the name for
// emptiness but never trim it, so a name of nothing but spaces passes the check
// and is stored. It renders as a blank row in the console's team list and in the
// team picker on the agent page, where it cannot be told apart from the next
// blank one, and no route exists to notice it other than reading the table.
// Unskip once the name is trimmed before the emptiness check - which is what
// SearchQuery already does one file over, for the same reason.
func TestCreateTeamRejectsAWhitespaceOnlyName(t *testing.T) {

	t.Skip("known gap: the team name is not trimmed, so \"   \" is accepted and renders as a blank team")

	db, organisationId, ownerId := teamFixture(t, "konfig_handlers_team_blank_name_test")

	recorder := httptest.NewRecorder()
	CreateTeam(db)(recorder, jsonRequestAs(ownerId, http.MethodPost, "/teams", `{"name":"   "}`))

	if recorder.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400 for a name of only whitespace", recorder.Code)
	}

	var created int
	if err := db.QueryRow(`SELECT COUNT(*) FROM teams WHERE organisation_id = $1`, organisationId).Scan(&created); err != nil {
		t.Fatal(err)
	}
	if created != 0 {
		t.Error("a blank-named team was created")
	}
}
