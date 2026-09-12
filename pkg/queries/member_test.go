package queries

import (
	"testing"

	"github.com/google/uuid"
)

// The membership surface: who is in an organisation, what role they hold, and how
// someone is removed from it. konfig is single-org, so a user belongs to exactly
// one organisation - which makes "remove a member" mean "move them somewhere
// else" rather than "delete them", and makes the last-owner count the thing that
// stops a tenant being left with nobody who can administer it.

func TestGetOrganisationMembersIsScopedAndPaged(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_members_test")

	for _, email := range []string{"ada@example.com", "grace@example.com", "linus@example.com"} {
		newUser(t, db, mine, email, "member")
	}
	newUser(t, db, theirs, "stranger@example.com", "owner")

	members, total, err := GetOrganisationMembers(t.Context(), db, mine, "", 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(members) != 3 || total != 3 {
		t.Fatalf("listed %d of %d, want this organisation's three", len(members), total)
	}
	if members[0].Email != "ada@example.com" || members[2].Email != "linus@example.com" {
		t.Errorf("order = %+v, want them by email", members)
	}
	for _, member := range members {
		if member.Email == "stranger@example.com" {
			t.Error("another organisation's member was listed: this page shows colleagues' addresses")
		}
	}

	t.Run("paging advances", func(t *testing.T) {
		first, total, err := GetOrganisationMembers(t.Context(), db, mine, "", 2, 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(first) != 2 || total != 3 {
			t.Fatalf("first page = %d of %d, want 2 of 3", len(first), total)
		}
		second, _, err := GetOrganisationMembers(t.Context(), db, mine, "", 2, 2)
		if err != nil {
			t.Fatal(err)
		}
		if len(second) != 1 || second[0].UserId == first[0].UserId {
			t.Errorf("second page = %+v, want the one member the first did not show", second)
		}
	})

	t.Run("search narrows the total too", func(t *testing.T) {
		members, total, err := GetOrganisationMembers(t.Context(), db, mine, "grace", 50, 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(members) != 1 || total != 1 {
			t.Errorf("searched %d of %d, want one: the total has to describe the filtered set or the pager offers empty pages", len(members), total)
		}
	})

	t.Run("an empty organisation returns an empty slice", func(t *testing.T) {
		empty := newOrg(t, db, "nobody")
		members, total, err := GetOrganisationMembers(t.Context(), db, empty, "", 50, 0)
		if err != nil {
			t.Fatal(err)
		}
		if members == nil {
			t.Fatal("nil rather than an empty slice: this serialises to null")
		}
		if len(members) != 0 || total != 0 {
			t.Errorf("an organisation with no members returned %d of %d", len(members), total)
		}
	})
}

// The last-owner count is what every "can this person leave or be demoted" check
// is built on. It excludes the user being asked about, counts only owners, and is
// scoped - all three, because the answer decides whether a tenant is left with
// nobody who can administer it.
func TestCountOtherOwners(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_owners_test")

	owner := newUser(t, db, mine, "owner@example.com", "owner")
	newUser(t, db, mine, "member@example.com", "member")
	newUser(t, db, theirs, "their-owner@example.com", "owner")

	count, err := CountOtherOwners(t.Context(), db, mine, owner)
	if err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Errorf("count = %d, want 0: a member is not an owner and another organisation's owner is not this one's", count)
	}

	second := newUser(t, db, mine, "second-owner@example.com", "owner")
	if count, err = CountOtherOwners(t.Context(), db, mine, owner); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Errorf("count = %d after a second owner joined, want 1", count)
	}
	if count, err = CountOtherOwners(t.Context(), db, mine, second); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Errorf("count excluding the second owner = %d, want the first one", count)
	}
}

// Changing a role is scoped, and the scoping is the whole control: without it any
// owner could promote themselves inside any tenant by naming its user id.
func TestUpdateMemberRoleIsScoped(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_member_role_test")

	member := newUser(t, db, mine, "member@example.com", "member")

	// UpdateMemberRole reports no error for a row it did not touch, so the check
	// is on the role rather than on the return.
	if err := UpdateMemberRole(t.Context(), db, member, theirs, "owner"); err != nil {
		t.Fatal(err)
	}
	user, err := GetUser(t.Context(), db, member)
	if err != nil {
		t.Fatal(err)
	}
	if user.Role != "member" {
		t.Errorf("another organisation promoted a user to %q", user.Role)
	}

	if err := UpdateMemberRole(t.Context(), db, member, mine, "owner"); err != nil {
		t.Fatal(err)
	}
	if user, err = GetUser(t.Context(), db, member); err != nil {
		t.Fatal(err)
	}
	if user.Role != "owner" {
		t.Errorf("role = %q, want the promotion the user's own organisation made", user.Role)
	}
}

// Ejecting is a move, not a delete: the user keeps their account and lands in a
// fresh personal organisation as its owner, with their old team memberships
// dropped. Deleting them instead would take an audit actor and a session with
// them, and leave the person with no way back in.
func TestEjectMemberSpinsThemOffIntoTheirOwnOrganisation(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_eject_test")

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	member := newUser(t, db, mine, "member@example.com", "member")
	stays := newUser(t, db, mine, "stays@example.com", "owner")
	if err := AddTeamMember(t.Context(), db, teamId, member); err != nil {
		t.Fatal(err)
	}
	if err := AddTeamMember(t.Context(), db, teamId, stays); err != nil {
		t.Fatal(err)
	}

	if err := EjectMember(t.Context(), db, mine, member); err != nil {
		t.Fatal(err)
	}

	user, err := GetUser(t.Context(), db, member)
	if err != nil {
		t.Fatalf("the ejected user's account went with them: %v", err)
	}
	if user.OrganisationId == mine {
		t.Error("the user is still in the organisation they were ejected from")
	}
	if user.Role != "owner" {
		t.Errorf("role in the spun-off organisation = %q, want owner: nobody else is in it", user.Role)
	}

	stillIn, err := IsTeamMember(t.Context(), db, teamId, member)
	if err != nil {
		t.Fatal(err)
	}
	if stillIn {
		t.Error("the ejected user is still on a team in the organisation they left, so a fleet command still reaches them")
	}
	if stillIn, err = IsTeamMember(t.Context(), db, teamId, stays); err != nil {
		t.Fatal(err)
	}
	if !stillIn {
		t.Error("ejecting one member emptied the team")
	}

	// The spun-off organisation is enrollable in its own right, and with its own
	// token: a configured AGENT_ENROLMENT_TOKEN belongs to the deployment's
	// organisation, not to one created by ejecting somebody.
	token, err := GetAgentToken(t.Context(), db, user.OrganisationId)
	if err != nil {
		t.Fatal(err)
	}
	if token == "" {
		t.Error("the spun-off organisation was issued no agent token and cannot enrol anything")
	}
	if mineToken, err := GetAgentToken(t.Context(), db, mine); err != nil || token == mineToken {
		t.Errorf("the spun-off organisation shares the old one's token (%q, %v)", token, err)
	}

	members, total, err := GetOrganisationMembers(t.Context(), db, user.OrganisationId, "", 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(members) != 1 || total != 1 || members[0].UserId != member {
		t.Errorf("the spun-off organisation holds %+v, want just the ejected user", members)
	}
}

// Ejecting somebody who is not in the organisation is refused rather than
// spinning off a stranger, so a request naming another tenant's user id cannot
// move them out of theirs.
func TestEjectMemberRefusesAnOutsider(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_eject_scope_test")

	outsider := newUser(t, db, theirs, "outsider@example.com", "owner")

	if err := EjectMember(t.Context(), db, mine, outsider); err == nil {
		t.Error("a user from another organisation was ejected")
	}
	user, err := GetUser(t.Context(), db, outsider)
	if err != nil {
		t.Fatal(err)
	}
	if user.OrganisationId != theirs {
		t.Errorf("the outsider was moved to %s anyway", user.OrganisationId)
	}

	if err := EjectMember(t.Context(), db, mine, uuid.New()); err == nil {
		t.Error("a user that does not exist was ejected")
	}
}
