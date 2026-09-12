package queries

import (
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

// An invitation token is a capability: whoever holds it joins the organisation it
// names. That makes the token lookup the security-relevant read here, and
// AcceptInvitation the most consequential write in the package - it moves a user
// between tenants, which changes what every org-scoped query in the rest of this
// file will return for them.

func inviteExpiry() time.Time { return time.Now().Add(48 * time.Hour) }

// The round trip, including the joined-in names. The invitation is shown to a
// person who has not logged in yet, so it has to carry the organisation and team
// it is for as text - an id would tell them nothing.
func TestInvitationRoundTripCarriesTheNames(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_invitation_test")

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	inviter := newUser(t, db, mine, "owner@example.com", "owner")

	invitation, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
		OrganisationId:  mine,
		Email:           "new@example.com",
		Role:            "member",
		TeamId:          &teamId,
		Token:           "token-with-team",
		InvitedByUserId: inviter,
		ExpiresAt:       inviteExpiry(),
	})
	if err != nil {
		t.Fatal(err)
	}

	if invitation.Email != "new@example.com" || invitation.Role != "member" {
		t.Errorf("invitation = %+v, want the one that was created", invitation)
	}
	if invitation.Status != "pending" {
		t.Errorf("status = %q, want the pending default", invitation.Status)
	}
	if invitation.OrganisationName != "mine" {
		t.Errorf("organisation name = %q: the invitee has no session and cannot resolve an id", invitation.OrganisationName)
	}
	if invitation.TeamId == nil || *invitation.TeamId != teamId || invitation.TeamName != "platform" {
		t.Errorf("team = %+v / %q, want the one that was named", invitation.TeamId, invitation.TeamName)
	}
	if invitation.ExpiresAt.IsZero() {
		t.Error("no expiry was recorded: a capability with no expiry is a permanent one")
	}
}

// An invitation with no team is the common case - join the organisation, pick a
// team later - and team_id is nullable. The nil has to survive as a nil rather
// than becoming a zero uuid that references nothing.
func TestInvitationWithoutATeam(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_invitation_no_team_test")

	inviter := newUser(t, db, mine, "owner@example.com", "owner")

	invitation, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
		OrganisationId: mine, Email: "new@example.com", Role: "member",
		Token: "token-no-team", InvitedByUserId: inviter, ExpiresAt: inviteExpiry(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if invitation.TeamId != nil {
		t.Errorf("team id = %v, want nil", invitation.TeamId)
	}
	if invitation.TeamName != "" {
		t.Errorf("team name = %q, want empty", invitation.TeamName)
	}
}

// The token lookup is not org-scoped, and cannot be: the person following the
// link has no session and no organisation yet. That is exactly why it must be
// exact - an unknown token is sql.ErrNoRows so the handler can 404 rather than
// leak whether a token exists.
func TestGetInvitationByTokenIsExact(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_invitation_token_test")

	inviter := newUser(t, db, mine, "owner@example.com", "owner")
	if _, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
		OrganisationId: mine, Email: "new@example.com", Role: "member",
		Token: "the-real-token", InvitedByUserId: inviter, ExpiresAt: inviteExpiry(),
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := GetInvitationByToken(t.Context(), db, "the-real-token"); err != nil {
		t.Fatal(err)
	}

	for _, token := range []string{"", "the-real-toke", "THE-REAL-TOKEN"} {
		if _, err := GetInvitationByToken(t.Context(), db, token); !errors.Is(err, sql.ErrNoRows) {
			t.Errorf("token %q returned %v, want sql.ErrNoRows unwrapped so the handler can 404", token, err)
		}
	}
}

// A token names exactly one invitation. Two invitations sharing a token would
// make the join ambiguous about which organisation the person lands in.
func TestInvitationTokensAreUnique(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_invitation_unique_test")

	mineInviter := newUser(t, db, mine, "owner@example.com", "owner")
	theirInviter := newUser(t, db, theirs, "other@example.com", "owner")

	args := CreateInvitationParams{
		OrganisationId: mine, Email: "new@example.com", Role: "member",
		Token: "shared", InvitedByUserId: mineInviter, ExpiresAt: inviteExpiry(),
	}
	if _, err := CreateInvitation(t.Context(), db, args); err != nil {
		t.Fatal(err)
	}

	args.OrganisationId = theirs
	args.InvitedByUserId = theirInviter
	if _, err := CreateInvitation(t.Context(), db, args); err == nil {
		t.Error("two organisations issued the same invitation token: the join is ambiguous about which one the person lands in")
	}
}

// The list is pending-only and org-scoped, and the total has to describe the same
// set the page came from. Revoking removes an invitation from the list without
// deleting it, so the record of who was invited survives.
func TestListInvitationsShowsOnlyThisOrganisationsPendingOnes(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_invitation_list_test")

	mineInviter := newUser(t, db, mine, "owner@example.com", "owner")
	theirInviter := newUser(t, db, theirs, "other@example.com", "owner")

	var revokable uuid.UUID
	for index, email := range []string{"alpha@example.com", "bravo@example.com", "charlie@example.com"} {
		invitation, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
			OrganisationId: mine, Email: email, Role: "member",
			Token: "token-" + email, InvitedByUserId: mineInviter, ExpiresAt: inviteExpiry(),
		})
		if err != nil {
			t.Fatal(err)
		}
		if index == 0 {
			revokable = invitation.Id
		}
		// created_at orders the list, and CURRENT_TIMESTAMP is per-statement.
		time.Sleep(2 * time.Millisecond)
	}
	if _, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
		OrganisationId: theirs, Email: "theirs@example.com", Role: "member",
		Token: "token-theirs", InvitedByUserId: theirInviter, ExpiresAt: inviteExpiry(),
	}); err != nil {
		t.Fatal(err)
	}

	invitations, total, err := ListInvitations(t.Context(), db, mine, "", 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(invitations) != 3 || total != 3 {
		t.Fatalf("listed %d of %d, want this organisation's three", len(invitations), total)
	}
	if invitations[0].Email != "charlie@example.com" {
		t.Errorf("order = %+v, want newest first", invitations)
	}
	for _, invitation := range invitations {
		if invitation.OrganisationId != mine {
			t.Errorf("listed another organisation's invitation: %+v", invitation)
		}
	}

	t.Run("revoking removes it from the list but keeps the record", func(t *testing.T) {
		if err := RevokeInvitation(t.Context(), db, revokable, mine); err != nil {
			t.Fatal(err)
		}
		invitations, total, err := ListInvitations(t.Context(), db, mine, "", 50, 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(invitations) != 2 || total != 2 {
			t.Errorf("listed %d of %d after a revoke, want two", len(invitations), total)
		}
		revoked, err := GetInvitationByToken(t.Context(), db, "token-alpha@example.com")
		if err != nil {
			t.Fatal(err)
		}
		if revoked.Status != "revoked" {
			t.Errorf("status = %q, want revoked: the record of who was invited has to survive", revoked.Status)
		}
	})

	t.Run("another organisation cannot revoke", func(t *testing.T) {
		invitation, err := GetInvitationByToken(t.Context(), db, "token-bravo@example.com")
		if err != nil {
			t.Fatal(err)
		}
		// RevokeInvitation reports no error for a row it did not touch, so the
		// assertion is on the status.
		if err := RevokeInvitation(t.Context(), db, invitation.Id, theirs); err != nil {
			t.Fatal(err)
		}
		if again, err := GetInvitationByToken(t.Context(), db, "token-bravo@example.com"); err != nil {
			t.Fatal(err)
		} else if again.Status != "pending" {
			t.Errorf("another organisation revoked an invitation: status is now %q", again.Status)
		}
	})

	t.Run("a search matching nothing returns an empty slice", func(t *testing.T) {
		invitations, total, err := ListInvitations(t.Context(), db, mine, "nobody@example.com", 50, 0)
		if err != nil {
			t.Fatal(err)
		}
		if invitations == nil {
			t.Fatal("nil rather than an empty slice: this serialises to null")
		}
		if len(invitations) != 0 || total != 0 {
			t.Errorf("a search matching nothing returned %d of %d", len(invitations), total)
		}
	})
}

// Accepting moves the user into the inviting organisation, joins the named team,
// and marks the invitation used. konfig is single-org, so this is a move rather
// than an addition: every org-scoped read in the rest of this package answers
// differently for that user afterwards.
func TestAcceptInvitationMovesTheUser(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_invitation_accept_test")

	teamId, err := CreateTeam(t.Context(), db, mine, "platform")
	if err != nil {
		t.Fatal(err)
	}
	inviter := newUser(t, db, mine, "owner@example.com", "owner")

	// The joiner is not the last owner of a non-empty organisation, so they are
	// free to leave: their old org has another owner in it.
	joiner := newUser(t, db, theirs, "joiner@example.com", "member")
	newUser(t, db, theirs, "stays@example.com", "owner")

	if _, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
		OrganisationId: mine, Email: "joiner@example.com", Role: "member", TeamId: &teamId,
		Token: "join-token", InvitedByUserId: inviter, ExpiresAt: inviteExpiry(),
	}); err != nil {
		t.Fatal(err)
	}

	accepted, err := AcceptInvitation(t.Context(), db, "join-token", joiner)
	if err != nil {
		t.Fatal(err)
	}
	if accepted.OrganisationId != mine {
		t.Errorf("accepted invitation names organisation %s, want %s", accepted.OrganisationId, mine)
	}

	user, err := GetUser(t.Context(), db, joiner)
	if err != nil {
		t.Fatal(err)
	}
	if user.OrganisationId != mine {
		t.Errorf("the user is still in organisation %s, want %s: every scoped read still answers for the old tenant", user.OrganisationId, mine)
	}
	if user.Role != "member" {
		t.Errorf("role = %q, want the one the invitation granted", user.Role)
	}

	member, err := IsTeamMember(t.Context(), db, teamId, joiner)
	if err != nil {
		t.Fatal(err)
	}
	if !member {
		t.Error("the user did not join the team the invitation named")
	}

	// The token is spent. Replaying it would let one invitation move any number
	// of people, which is the whole point of marking it accepted.
	if _, err := AcceptInvitation(t.Context(), db, "join-token", joiner); err == nil {
		t.Error("an accepted invitation was accepted again")
	}
}

// The three refusals, all of which happen before anything is written: an expired
// token, a token that is not pending, and an invitation to the organisation the
// user is already in. Each of them would otherwise be a silent move.
func TestAcceptInvitationRefusals(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_invitation_refuse_test")

	inviter := newUser(t, db, mine, "owner@example.com", "owner")
	joiner := newUser(t, db, theirs, "joiner@example.com", "member")
	newUser(t, db, theirs, "stays@example.com", "owner")
	insider := newUser(t, db, mine, "insider@example.com", "member")

	t.Run("an expired invitation", func(t *testing.T) {
		if _, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
			OrganisationId: mine, Email: "joiner@example.com", Role: "member",
			Token: "expired", InvitedByUserId: inviter, ExpiresAt: time.Now().Add(-time.Hour),
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := AcceptInvitation(t.Context(), db, "expired", joiner); err == nil {
			t.Error("an expired invitation was accepted: the expiry is what bounds the capability")
		}
	})

	t.Run("a revoked invitation", func(t *testing.T) {
		invitation, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
			OrganisationId: mine, Email: "joiner@example.com", Role: "member",
			Token: "revoked", InvitedByUserId: inviter, ExpiresAt: inviteExpiry(),
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := RevokeInvitation(t.Context(), db, invitation.Id, mine); err != nil {
			t.Fatal(err)
		}
		if _, err := AcceptInvitation(t.Context(), db, "revoked", joiner); err == nil {
			t.Error("a revoked invitation was accepted: revoking is how an operator takes the capability back")
		}
	})

	t.Run("an unknown token", func(t *testing.T) {
		if _, err := AcceptInvitation(t.Context(), db, "never-issued", joiner); err == nil {
			t.Error("an invitation that was never issued was accepted")
		}
	})

	t.Run("already a member", func(t *testing.T) {
		if _, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
			OrganisationId: mine, Email: "insider@example.com", Role: "owner",
			Token: "already-in", InvitedByUserId: inviter, ExpiresAt: inviteExpiry(),
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := AcceptInvitation(t.Context(), db, "already-in", insider); err == nil {
			t.Error("a user accepted an invitation to the organisation they are already in: this is a role change disguised as a join")
		}
	})

	// Nothing above may have moved the user.
	user, err := GetUser(t.Context(), db, joiner)
	if err != nil {
		t.Fatal(err)
	}
	if user.OrganisationId != theirs {
		t.Errorf("a refused acceptance moved the user anyway: they are now in %s", user.OrganisationId)
	}
}

// The last owner of a non-empty organisation cannot walk away from it: leaving
// would strand the remaining members in a tenant nobody can administer. An
// organisation with no one else in it is disposed of instead, which is the case
// that makes the rule bearable.
func TestAcceptInvitationEnforcesTheLastOwnerRule(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_invitation_last_owner_test")

	inviter := newUser(t, db, mine, "owner@example.com", "owner")

	lastOwner := newUser(t, db, theirs, "last@example.com", "owner")
	stranded := newUser(t, db, theirs, "stranded@example.com", "member")

	if _, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
		OrganisationId: mine, Email: "last@example.com", Role: "member",
		Token: "poach-the-owner", InvitedByUserId: inviter, ExpiresAt: inviteExpiry(),
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := AcceptInvitation(t.Context(), db, "poach-the-owner", lastOwner); err == nil {
		t.Fatal("the last owner left a non-empty organisation: its remaining members are now in a tenant nobody can administer")
	}

	// Once the organisation is empty but for them, leaving is fine - and the
	// organisation goes with them rather than lingering with no members.
	if _, err := db.Exec(`DELETE FROM users WHERE id = $1`, stranded); err != nil {
		t.Fatal(err)
	}
	if _, err := AcceptInvitation(t.Context(), db, "poach-the-owner", lastOwner); err != nil {
		t.Fatalf("the last owner of an empty organisation could not leave: %v", err)
	}

	user, err := GetUser(t.Context(), db, lastOwner)
	if err != nil {
		t.Fatal(err)
	}
	if user.OrganisationId != mine {
		t.Errorf("the user is in %s, want the inviting organisation", user.OrganisationId)
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM organisations WHERE id = $1`, theirs); got != 0 {
		t.Error("the emptied organisation was left behind: an organisation with no members is one nobody can ever reach or delete")
	}
}

// A solo owner leaving a configured organisation.
//
// This is the case that could not complete. The organisation being left is
// disposed of because nobody is left in it, and before 0024 that DELETE raised a
// foreign key violation from git_sources and org_keys - the two tables any real
// organisation has rows in, one for being pointed at a repository and one for
// having ever sealed a secret. The violation poisoned the transaction, so the
// commit failed and the accept rolled back; because every error in that block
// was discarded, what the member saw was a driver message about an aborted
// transaction on an action that looked unrelated.
//
// The assertion is therefore not only that the accept succeeds, but that the
// configuration went with the organisation rather than outliving it.
func TestAcceptInvitationDisposesOfAConfiguredOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_invitation_configured_org_test")

	inviter := newUser(t, db, mine, "owner@example.com", "owner")

	// The joiner owns "theirs" alone, so leaving empties it.
	joiner := newUser(t, db, theirs, "solo@example.com", "owner")

	// The rows that made the delete fail: a repository and a sealing keypair.
	if _, err := db.Exec(
		`INSERT INTO git_sources (organisation_id, repo, branch, webhook_secret) VALUES ($1, 'git@example.com:org/config.git', 'main', 'secret')`,
		theirs,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO org_keys (organisation_id, public_key, encrypted_private_key) VALUES ($1, '\x00', '\x00')`,
		theirs,
	); err != nil {
		t.Fatal(err)
	}

	// And one of each cascading table, to prove the sweep is complete rather
	// than just complete enough for the constraint to pass.
	if _, err := db.Exec(
		`INSERT INTO profiles (organisation_id, name, document) VALUES ($1, 'all', '')`, theirs,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO teams (organisation_id, name) VALUES ($1, 'platform')`, theirs,
	); err != nil {
		t.Fatal(err)
	}

	if _, err := CreateInvitation(t.Context(), db, CreateInvitationParams{
		OrganisationId: mine, Email: "solo@example.com", Role: "member",
		Token: "configured-org-token", InvitedByUserId: inviter, ExpiresAt: inviteExpiry(),
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := AcceptInvitation(t.Context(), db, "configured-org-token", joiner); err != nil {
		t.Fatalf("accepting the invitation failed: %v", err)
	}

	user, err := GetUser(t.Context(), db, joiner)
	if err != nil {
		t.Fatal(err)
	}
	if user.OrganisationId != mine {
		t.Errorf("the user is in organisation %s, want %s", user.OrganisationId, mine)
	}

	if left := countRows(t, db, `SELECT COUNT(*) FROM organisations WHERE id = $1`, theirs); left != 0 {
		t.Errorf("the emptied organisation is still there (%d rows): the delete was rolled back", left)
	}

	for _, table := range []string{"git_sources", "org_keys", "profiles", "teams"} {
		query := `SELECT COUNT(*) FROM ` + table + ` WHERE organisation_id = $1`
		if left := countRows(t, db, query, theirs); left != 0 {
			t.Errorf("%s kept %d row(s) for the deleted organisation: the cascade does not reach it", table, left)
		}
	}
}
