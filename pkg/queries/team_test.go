package queries

import (
	"testing"
)

// Teams are the org's membership structure and the thing agents are attached to,
// so a team read that crosses an organisation boundary exposes colleagues'
// addresses and lets one tenant rename or delete another's grouping. Every write
// below is scoped in SQL; the tests are what says so, because several of them
// report no error for a row they did not touch and only the row can tell.

func TestTeamRoundTripAndMemberCount(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_team_test")

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}

	teams, total, err := ListTeams(t.Context(), db, mine, "", 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if total != 1 || len(teams) != 1 {
		t.Fatalf("listed %d of %d teams, want one", len(teams), total)
	}
	if teams[0].Id != teamId || teams[0].Name != "platform" || teams[0].OrganisationId != mine {
		t.Errorf("team = %+v, want the one that was created", teams[0])
	}
	if teams[0].MemberCount != 0 {
		t.Errorf("a fresh team reports %d members", teams[0].MemberCount)
	}
	if teams[0].CreatedAt.IsZero() {
		t.Error("created_at was not set by the database default")
	}

	userId := newUser(t, db, mine, "ops@example.com", "owner")
	if err := AddTeamMember(t.Context(), db, teamId, userId); err != nil {
		t.Fatal(err)
	}

	if teams, _, err = ListTeams(t.Context(), db, mine, "", 50, 0); err != nil {
		t.Fatal(err)
	}
	if teams[0].MemberCount != 1 {
		t.Errorf("member count = %d after one join, want 1: this is the number the console shows on the team card", teams[0].MemberCount)
	}
}

// Adding the same member twice is a no-op rather than an error, because the
// invitation-accept path adds a user to a team it may already be in and must not
// fail the whole accept over it.
func TestAddTeamMemberIsIdempotent(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_team_member_test")

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	userId := newUser(t, db, mine, "ops@example.com", "owner")

	for range 2 {
		if err := AddTeamMember(t.Context(), db, teamId, userId); err != nil {
			t.Fatalf("adding a member twice: %v", err)
		}
	}

	member, err := IsTeamMember(t.Context(), db, teamId, userId)
	if err != nil {
		t.Fatal(err)
	}
	if !member {
		t.Fatal("the user is not in the team it was added to")
	}

	members, err := ListTeamMembers(t.Context(), db, teamId)
	if err != nil {
		t.Fatal(err)
	}
	if len(members) != 1 {
		t.Errorf("the team holds %d membership rows for one user", len(members))
	}
	if members[0].Email != "ops@example.com" || members[0].Role != "owner" {
		t.Errorf("member = %+v, want the user that joined", members[0])
	}

	if err := RemoveTeamMember(t.Context(), db, teamId, userId); err != nil {
		t.Fatal(err)
	}
	if member, err = IsTeamMember(t.Context(), db, teamId, userId); err != nil {
		t.Fatal(err)
	}
	if member {
		t.Error("the user is still in the team after being removed")
	}
	if err := RemoveTeamMember(t.Context(), db, teamId, userId); err != nil {
		t.Errorf("removing a user that is not a member errored: %v", err)
	}
}

// Every team read and write is scoped. Rename and delete report no error for a
// row they did not touch, so the assertion has to be on the row: a foreign
// caller must find the team exactly as it left it.
func TestTeamsAreScopedToTheirOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_team_scope_test")

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := CreateTeam(t.Context(), db, theirs, "theirs"); err != nil {
		t.Fatal(err)
	}

	teams, total, err := ListTeams(t.Context(), db, mine, "", 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if total != 1 || len(teams) != 1 || teams[0].Name != "platform" {
		t.Errorf("listed %+v (total %d), want only this organisation's team", teams, total)
	}

	inOrg, err := TeamInOrg(t.Context(), db, teamId, theirs)
	if err != nil {
		t.Fatal(err)
	}
	if inOrg {
		t.Error("a team was reported as belonging to another organisation: this is the check every team-scoped handler gates on")
	}

	if err := RenameTeam(t.Context(), db, teamId, theirs, "hijacked"); err != nil {
		t.Fatal(err)
	}
	if err := DeleteTeam(t.Context(), db, teamId, theirs); err != nil {
		t.Fatal(err)
	}

	if teams, _, err = ListTeams(t.Context(), db, mine, "", 50, 0); err != nil {
		t.Fatal(err)
	}
	if len(teams) != 1 || teams[0].Name != "platform" {
		t.Errorf("the team was renamed or deleted by another organisation: %+v", teams)
	}
}

// The list is a page with a total, so the console can page through it, and the
// total has to describe the same filtered set the page came from - otherwise the
// pager offers pages that come back empty.
func TestListTeamsPagesAndSearches(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_team_page_test")

	for _, name := range []string{"alpha", "bravo", "charlie", "platform"} {
		if _, err := CreateTeam(t.Context(), db, mine, name); err != nil {
			t.Fatal(err)
		}
	}

	t.Run("ordered by name", func(t *testing.T) {
		teams, total, err := ListTeams(t.Context(), db, mine, "", 50, 0)
		if err != nil {
			t.Fatal(err)
		}
		if total != 4 || len(teams) != 4 {
			t.Fatalf("listed %d of %d, want four", len(teams), total)
		}
		if teams[0].Name != "alpha" || teams[3].Name != "platform" {
			t.Errorf("order = %+v, want them by name", teams)
		}
	})

	t.Run("paging advances", func(t *testing.T) {
		first, total, err := ListTeams(t.Context(), db, mine, "", 2, 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(first) != 2 || total != 4 {
			t.Fatalf("first page = %d of %d, want 2 of 4: the total describes the whole set, not the page", len(first), total)
		}
		second, _, err := ListTeams(t.Context(), db, mine, "", 2, 2)
		if err != nil {
			t.Fatal(err)
		}
		if len(second) != 2 || second[0].Id == first[0].Id {
			t.Errorf("the second page repeated the first: %+v", second)
		}
	})

	t.Run("search narrows the total too", func(t *testing.T) {
		teams, total, err := ListTeams(t.Context(), db, mine, "l", 50, 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(teams) != 3 {
			t.Fatalf("searched %d teams, want alpha, charlie and platform: %+v", len(teams), teams)
		}
		if total != 3 {
			t.Errorf("total = %d under a search returning 3: the pager would offer pages that come back empty", total)
		}
	})

	t.Run("a search matching nothing returns an empty slice", func(t *testing.T) {
		teams, total, err := ListTeams(t.Context(), db, mine, "no-such-team", 50, 0)
		if err != nil {
			t.Fatal(err)
		}
		if teams == nil {
			t.Fatal("nil rather than an empty slice: this serialises to null")
		}
		if len(teams) != 0 || total != 0 {
			t.Errorf("a search matching nothing returned %d of %d", len(teams), total)
		}
	})
}

// Deleting a team takes its memberships with it. Leaving them would leave rows
// pointing at a team nothing can name, counted by nothing and readable by no one.
func TestDeletingATeamRemovesItsMemberships(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_team_delete_test")

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	userId := newUser(t, db, mine, "ops@example.com", "owner")
	if err := AddTeamMember(t.Context(), db, teamId, userId); err != nil {
		t.Fatal(err)
	}

	if err := DeleteTeam(t.Context(), db, teamId, mine); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM team_members WHERE team_id = $1`, teamId); got != 0 {
		t.Errorf("%d memberships outlived their team", got)
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM users WHERE id = $1`, userId); got != 1 {
		t.Error("deleting a team deleted its members: a team is a grouping, not an account")
	}
}

// A team with no members lists an empty slice rather than nil, which is the page
// a newly created team shows.
func TestListTeamMembersReturnsAnEmptySlice(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_team_members_empty_test")

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}

	members, err := ListTeamMembers(t.Context(), db, teamId)
	if err != nil {
		t.Fatal(err)
	}
	if members == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null on a freshly created team")
	}
	if len(members) != 0 {
		t.Errorf("a fresh team has %d members", len(members))
	}
}
