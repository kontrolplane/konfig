package queries

import (
	"testing"

	"github.com/google/uuid"
)

// Attaching an agent to a team is how a host is targeted by name rather than by
// facts, so these three functions decide which machines a fleet command reaches.
// All of them are scoped by joining through teams to the organisation, which is
// the only place the agent's own tenant is checked - an agent id is a hostname,
// and nothing about the string says whose it is.

// SetAgentTeams replaces the attachments, and the clear that precedes the insert
// is the part that had to be scoped: the insert already refused a foreign team,
// but the clear did not, so a request naming another tenant's agent detached it
// from every team it had.
func TestSetAgentTeamsReplacesWithinTheOrganisation(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_agent_team_test")
	newAgent(t, db, "web-01", mine)

	platform, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	database, err := CreateTeam(t.Context(), db, mine, "database")
	if err != nil {
		t.Fatal(err)
	}

	if err := SetAgentTeams(t.Context(), db, "web-01", []uuid.UUID{platform, database}, mine); err != nil {
		t.Fatal(err)
	}

	teams, err := GetAgentTeams(t.Context(), db, "web-01", mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(teams) != 2 {
		t.Fatalf("the agent is on %d teams, want both: %+v", len(teams), teams)
	}
	if teams[0].Name != "database" || teams[1].Name != "platform" {
		t.Errorf("teams = %+v, want them by name", teams)
	}

	if err := SetAgentTeams(t.Context(), db, "web-01", []uuid.UUID{platform}, mine); err != nil {
		t.Fatal(err)
	}
	if teams, err = GetAgentTeams(t.Context(), db, "web-01", mine); err != nil {
		t.Fatal(err)
	}
	if len(teams) != 1 || teams[0].Name != "platform" {
		t.Errorf("teams = %+v, want only the one the replace kept: a detached team still targeting the host is a command reaching a machine nobody meant", teams)
	}

	// Detaching from everything is a legitimate call, and it must not be read as
	// "leave it as it is".
	if err := SetAgentTeams(t.Context(), db, "web-01", nil, mine); err != nil {
		t.Fatal(err)
	}
	if teams, err = GetAgentTeams(t.Context(), db, "web-01", mine); err != nil {
		t.Fatal(err)
	}
	if len(teams) != 0 {
		t.Errorf("the agent is still on %+v after being detached from everything", teams)
	}
}

// A foreign team id is skipped silently rather than attached, and a call from
// another organisation cannot detach an agent from the teams it is really on.
// Both halves matter: the first is the attachment nobody may make, the second is
// the detachment that would quietly stop a host being reached.
func TestSetAgentTeamsRefusesAnotherOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_agent_team_scope_test")
	newAgent(t, db, "web-01", mine)

	ourTeam, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	theirTeam, err := CreateTeam(t.Context(), db, theirs, "theirs")
	if err != nil {
		t.Fatal(err)
	}

	if err := SetAgentTeams(t.Context(), db, "web-01", []uuid.UUID{ourTeam}, mine); err != nil {
		t.Fatal(err)
	}

	// Attaching a foreign team is skipped rather than refused loudly, so the
	// assertion is on the attachments rather than on the error.
	if err := SetAgentTeams(t.Context(), db, "web-01", []uuid.UUID{ourTeam, theirTeam}, mine); err != nil {
		t.Fatal(err)
	}
	teams, err := GetAgentTeams(t.Context(), db, "web-01", mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(teams) != 1 || teams[0].Id != ourTeam {
		t.Errorf("teams = %+v, want only this organisation's: an agent on another tenant's team is targetable from it", teams)
	}

	if err := SetAgentTeams(t.Context(), db, "web-01", []uuid.UUID{theirTeam}, theirs); err != nil {
		t.Fatal(err)
	}
	if teams, err = GetAgentTeams(t.Context(), db, "web-01", mine); err != nil {
		t.Fatal(err)
	}
	if len(teams) != 1 || teams[0].Id != ourTeam {
		t.Errorf("another organisation detached the agent from its teams: %+v", teams)
	}

	// And the half this test was missing: that the attach above wrote nothing.
	//
	// The call on the previous lines is the foreign organisation attaching
	// *our* agent to *its own* team, which is the cross-tenant write - and the
	// only assertion after it looked at our view, which is unchanged either
	// way. So the test passed while the attachment was live, and
	// GET /teams/{id}/agents then returned our agent's whole record, facts
	// included, to that organisation. Asserting on theirs is what makes the
	// test's name true.
	foreign, err := GetAgentTeams(t.Context(), db, "web-01", theirs)
	if err != nil {
		t.Fatal(err)
	}
	if len(foreign) != 0 {
		t.Errorf("another organisation attached our agent to its team: %+v", foreign)
	}
}

// Both reads are scoped, so an agent id from another tenant yields nothing rather
// than that tenant's team names, and a foreign team id lists no members.
func TestAgentTeamReadsAreScoped(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_agent_team_read_test")
	newAgent(t, db, "web-01", mine)

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	if err := SetAgentTeams(t.Context(), db, "web-01", []uuid.UUID{teamId}, mine); err != nil {
		t.Fatal(err)
	}

	teams, err := GetAgentTeams(t.Context(), db, "web-01", theirs)
	if err != nil {
		t.Fatal(err)
	}
	if teams == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null")
	}
	if len(teams) != 0 {
		t.Errorf("another organisation read an agent's teams: %+v", teams)
	}

	agents, err := ListTeamAgentIds(t.Context(), db, teamId, theirs)
	if err != nil {
		t.Fatal(err)
	}
	if agents == nil {
		t.Fatal("nil rather than an empty slice: the dispatch path ranges over this")
	}
	if len(agents) != 0 {
		t.Errorf("another organisation listed a team's agents: %v", agents)
	}

	ours, err := ListTeamAgentIds(t.Context(), db, teamId, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(ours) != 1 || ours[0] != "web-01" {
		t.Errorf("the team's own organisation listed %v, want web-01", ours)
	}
}

// A team with no agents and an agent on no teams both answer with an empty slice.
// The dispatch path ranges over the agent list to decide who a command reaches,
// and the console renders the team list, so a null on either is a real failure on
// the ordinary empty case.
func TestAgentTeamReadsReturnEmptySlices(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_agent_team_empty_test")
	newAgent(t, db, "unattached", mine)

	teamId, err := CreateTeam(t.Context(), db, mine, "empty")
	if err != nil {
		t.Fatal(err)
	}

	teams, err := GetAgentTeams(t.Context(), db, "unattached", mine)
	if err != nil {
		t.Fatal(err)
	}
	if teams == nil || len(teams) != 0 {
		t.Errorf("an agent on no teams returned %#v", teams)
	}

	agents, err := ListTeamAgentIds(t.Context(), db, teamId, mine)
	if err != nil {
		t.Fatal(err)
	}
	if agents == nil || len(agents) != 0 {
		t.Errorf("a team with no agents returned %#v", agents)
	}

	// An agent that was never registered is not an error either - it is simply on
	// no teams, which is what the console shows while an enrolment is pending.
	if teams, err = GetAgentTeams(t.Context(), db, "never-registered", mine); err != nil {
		t.Fatal(err)
	}
	if len(teams) != 0 {
		t.Errorf("an unregistered agent is on %+v", teams)
	}
}

// Attachments do not outlive either side. Deleting the agent takes them, and so
// does deleting the team: an attachment naming something gone would keep a host
// in a target set nothing can name.
func TestAgentTeamAttachmentsGoWithEitherSide(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_agent_team_cascade_test")
	newAgent(t, db, "web-01", mine)
	newAgent(t, db, "web-02", mine)

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	otherTeam, err := CreateTeam(t.Context(), db, mine, "database")
	if err != nil {
		t.Fatal(err)
	}

	for _, agent := range []string{"web-01", "web-02"} {
		if err := SetAgentTeams(t.Context(), db, agent, []uuid.UUID{teamId, otherTeam}, mine); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := db.Exec(`DELETE FROM agents WHERE id = 'web-01'`); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM agent_teams WHERE agent_id = 'web-01'`); got != 0 {
		t.Errorf("%d attachments outlived their agent", got)
	}

	if err := DeleteTeam(t.Context(), db, teamId, mine); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM agent_teams WHERE team_id = $1`, teamId); got != 0 {
		t.Errorf("%d attachments outlived their team", got)
	}

	teams, err := GetAgentTeams(t.Context(), db, "web-02", mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(teams) != 1 || teams[0].Id != otherTeam {
		t.Errorf("the surviving agent's other attachment went too: %+v", teams)
	}
}
