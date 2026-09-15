package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// A team attachment is what puts an agent in range of a profile, so setting them
// decides what configuration the machine converges to. The ids come off the wire
// as strings and every one of them has to parse before any of them is applied -
// a partial apply would leave the agent attached to some teams and not others
// with a 400 reported, which is the worst of both.
func TestSetAgentTeamsValidatesTheBody(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_set_agent_teams_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	// organisation_id matters: the insert in SetAgentTeams now requires the
	// agent to belong to the caller's organisation, so an org-less fixture
	// would make every attach here a silent no-op.
	if _, err := db.Exec(`INSERT INTO agents (id, status, last_seen, organisation_id) VALUES ('agent-1', 'online', now(), $1)`, organisationId); err != nil {
		t.Fatal(err)
	}
	teamId, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}
	if err := queries.SetAgentTeams(t.Context(), db, "agent-1", []uuid.UUID{teamId}, organisationId); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name string
		body string
	}{
		{"malformed json", `{"team_ids":`},
		{"team ids are not a list", `{"team_ids":"platform"}`},
		{"a team id is not a uuid", `{"team_ids":["nope"]}`},
		{"one good id and one bad", fmt.Sprintf(`{"team_ids":[%q,"nope"]}`, teamId)},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			request := withVars(jsonRequestAs(ownerId, http.MethodPut, "/agents/agent-1/teams", tc.body), map[string]string{"id": "agent-1"})
			recorder := httptest.NewRecorder()

			SetAgentTeams(db)(recorder, request)

			if recorder.Code != http.StatusBadRequest {
				t.Errorf("status = %d, want 400: %q", recorder.Code, recorder.Body.String())
			}
		})
	}

	// A refused request must leave the existing attachment alone: the agent is
	// still running against whatever the last accepted call said.
	teams, err := queries.GetAgentTeams(t.Context(), db, "agent-1", organisationId)
	if err != nil {
		t.Fatal(err)
	}
	if len(teams) != 1 {
		t.Errorf("the agent has %d teams after refused requests, want its original one", len(teams))
	}
}

// The replacement semantics, end to end: the call sets the attachments rather
// than adding to them, and an empty list is how an agent is detached from
// everything. 204 rather than 200, because there is nothing to send back.
func TestSetAgentTeamsReplacesTheAttachments(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_agent_teams_replace_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	// organisation_id matters: the insert in SetAgentTeams now requires the
	// agent to belong to the caller's organisation, so an org-less fixture
	// would make every attach here a silent no-op.
	if _, err := db.Exec(`INSERT INTO agents (id, status, last_seen, organisation_id) VALUES ('agent-1', 'online', now(), $1)`, organisationId); err != nil {
		t.Fatal(err)
	}

	platform, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}
	database, err := queries.CreateTeam(t.Context(), db, organisationId, "database")
	if err != nil {
		t.Fatal(err)
	}

	set := func(body string) {
		t.Helper()

		request := withVars(jsonRequestAs(ownerId, http.MethodPut, "/agents/agent-1/teams", body), map[string]string{"id": "agent-1"})
		recorder := httptest.NewRecorder()

		SetAgentTeams(db)(recorder, request)

		if recorder.Code != http.StatusNoContent {
			t.Fatalf("status = %d, want 204: %q", recorder.Code, recorder.Body.String())
		}
		if recorder.Body.Len() != 0 {
			t.Errorf("a 204 carried a body: %q", recorder.Body.String())
		}
	}

	set(fmt.Sprintf(`{"team_ids":[%q,%q]}`, platform, database))

	read := httptest.NewRecorder()
	GetAgentTeams(db)(read, withVars(requestAs(ownerId, http.MethodGet, "/agents/agent-1/teams", nil), map[string]string{"id": "agent-1"}))
	if read.Code != http.StatusOK {
		t.Fatalf("status = %d: %q", read.Code, read.Body.String())
	}
	var attached []types.AgentTeam
	decodeJSON(t, read, &attached)
	if len(attached) != 2 {
		t.Fatalf("the agent is on %d teams, want 2", len(attached))
	}

	// Setting one team drops the other rather than adding to it.
	set(fmt.Sprintf(`{"team_ids":[%q]}`, platform))
	teams, err := queries.GetAgentTeams(t.Context(), db, "agent-1", organisationId)
	if err != nil {
		t.Fatal(err)
	}
	if len(teams) != 1 || teams[0].Name != "platform" {
		t.Errorf("attachments = %v, want only platform", teams)
	}

	// The empty list detaches, which is how an agent is taken out of range of
	// every profile without being deleted.
	set(`{"team_ids":[]}`)
	teams, err = queries.GetAgentTeams(t.Context(), db, "agent-1", organisationId)
	if err != nil {
		t.Fatal(err)
	}
	if len(teams) != 0 {
		t.Errorf("attachments = %v, want none", teams)
	}
}

// Both halves of the tenant boundary on one path. A team id belonging to another
// organisation is skipped rather than attached, so a manager cannot pull their
// agent into a stranger's team; and an agent id belonging to another tenant must
// not be detached from the teams it is on, which is what the scoped clear is
// for - the insert already refused the foreign team, the delete once did not.
func TestSetAgentTeamsCannotReachAnotherTenant(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_agent_teams_tenant_test")

	acme := newOrganisation(t, db, "acme")
	acmeOwner := newUser(t, db, acme, "owner@acme.example", types.RoleOwner)
	globex := newOrganisation(t, db, "globex")
	globexOwner := newUser(t, db, globex, "owner@globex.example", types.RoleOwner)

	// Each agent belongs to its own organisation, which is what makes this
	// test test its own name. The fixtures used to insert both with no
	// organisation at all, so every "cannot reach another tenant" assertion
	// below held because the *team* was foreign and never because the *agent*
	// was - and the missing agent-side predicate in insertAgentTeamQuery
	// survived a test written to catch it.
	for agentId, owner := range map[string]uuid.UUID{"acme-agent": acme, "globex-agent": globex} {
		if _, err := db.Exec(`INSERT INTO agents (id, status, last_seen, organisation_id) VALUES ($1, 'online', now(), $2)`, agentId, owner); err != nil {
			t.Fatal(err)
		}
	}

	globexTeam, err := queries.CreateTeam(t.Context(), db, globex, "their-team")
	if err != nil {
		t.Fatal(err)
	}
	if err := queries.SetAgentTeams(t.Context(), db, "globex-agent", []uuid.UUID{globexTeam}, globex); err != nil {
		t.Fatal(err)
	}

	t.Run("a foreign team is skipped", func(t *testing.T) {

		request := withVars(jsonRequestAs(acmeOwner, http.MethodPut, "/agents/acme-agent/teams", fmt.Sprintf(`{"team_ids":[%q]}`, globexTeam)), map[string]string{"id": "acme-agent"})
		recorder := httptest.NewRecorder()

		SetAgentTeams(db)(recorder, request)

		if recorder.Code != http.StatusNoContent {
			t.Fatalf("status = %d, want 204: %q", recorder.Code, recorder.Body.String())
		}

		var attached int
		if err := db.QueryRow(`SELECT COUNT(*) FROM agent_teams WHERE agent_id = 'acme-agent'`).Scan(&attached); err != nil {
			t.Fatal(err)
		}
		if attached != 0 {
			t.Errorf("the agent was attached to %d foreign teams", attached)
		}
	})

	t.Run("a foreign agent is not detached", func(t *testing.T) {

		request := withVars(jsonRequestAs(acmeOwner, http.MethodPut, "/agents/globex-agent/teams", `{"team_ids":[]}`), map[string]string{"id": "globex-agent"})
		recorder := httptest.NewRecorder()

		SetAgentTeams(db)(recorder, request)

		teams, err := queries.GetAgentTeams(t.Context(), db, "globex-agent", globex)
		if err != nil {
			t.Fatal(err)
		}
		if len(teams) != 1 {
			t.Error("a neighbouring tenant detached the agent from its team")
		}
	})

	t.Run("a foreign agent's teams are not readable", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		GetAgentTeams(db)(recorder, withVars(requestAs(acmeOwner, http.MethodGet, "/agents/globex-agent/teams", nil), map[string]string{"id": "globex-agent"}))

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %q", recorder.Code, recorder.Body.String())
		}
		var teams []types.AgentTeam
		decodeJSON(t, recorder, &teams)
		if len(teams) != 0 {
			t.Errorf("a neighbouring tenant read %v as the agent's teams", teams)
		}
		if body := recorder.Body.String(); body != "[]\n" {
			t.Errorf("body = %q, want []", body)
		}

		// Sanity: the owning tenant does see it, so the empty answer above is
		// scoping rather than an empty table.
		owned := httptest.NewRecorder()
		GetAgentTeams(db)(owned, withVars(requestAs(globexOwner, http.MethodGet, "/agents/globex-agent/teams", nil), map[string]string{"id": "globex-agent"}))
		var theirs []types.AgentTeam
		decodeJSON(t, owned, &theirs)
		if len(theirs) != 1 {
			t.Errorf("the owning tenant sees %v", theirs)
		}
	})
}

// An unknown agent id is not an error: an agent that has never been attached to
// anything has no rows, and the console asks about it while rendering the agent
// page. It has to answer an empty array rather than a 404 or a null.
func TestGetAgentTeamsForAnUnattachedAgent(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_agent_teams_empty_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	recorder := httptest.NewRecorder()
	GetAgentTeams(db)(recorder, withVars(requestAs(ownerId, http.MethodGet, "/agents/never-seen/teams", nil), map[string]string{"id": "never-seen"}))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
	}
	if body := recorder.Body.String(); body != "[]\n" {
		t.Errorf("body = %q, want []; a null crashes the agent page", body)
	}
}
