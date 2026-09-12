package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// An invitation is a bearer credential for joining an organisation, so its body
// is validated before anything is minted: the role decides what the invitee can
// do on arrival, and the team decides what they can see.
func TestCreateInvitationValidatesItsBody(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_create_invitation_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)
	adminId := newUser(t, db, organisationId, "admin@acme.example", types.RoleAdmin)

	teamId, err := queries.CreateTeam(t.Context(), db, organisationId, "platform")
	if err != nil {
		t.Fatal(err)
	}

	otherOrg := newOrganisation(t, db, "globex")
	otherTeamId, err := queries.CreateTeam(t.Context(), db, otherOrg, "their-team")
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name   string
		caller uuid.UUID
		body   string
		want   int
	}{
		{"malformed json", ownerId, `{"email":`, http.StatusBadRequest},
		{"missing email", ownerId, `{}`, http.StatusBadRequest},
		{"empty email", ownerId, `{"email":""}`, http.StatusBadRequest},
		{"unknown role", ownerId, `{"email":"new@acme.example","role":"superuser"}`, http.StatusBadRequest},
		{"team id is not a uuid", ownerId, `{"email":"new@acme.example","team_id":"nope"}`, http.StatusBadRequest},
		{"another tenant's team", ownerId, fmt.Sprintf(`{"email":"new@acme.example","team_id":%q}`, otherTeamId), http.StatusBadRequest},
		{"unknown team", ownerId, fmt.Sprintf(`{"email":"new@acme.example","team_id":%q}`, uuid.New()), http.StatusBadRequest},
		{"an admin inviting an owner", adminId, `{"email":"new@acme.example","role":"owner"}`, http.StatusForbidden},
		{"an owner inviting an owner", ownerId, `{"email":"coowner@acme.example","role":"owner"}`, http.StatusCreated},
		{"an empty team id is no team", ownerId, `{"email":"noteam@acme.example","team_id":""}`, http.StatusCreated},
		{"with a team", ownerId, fmt.Sprintf(`{"email":"team@acme.example","team_id":%q}`, teamId), http.StatusCreated},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			recorder := httptest.NewRecorder()
			CreateInvitation(db)(recorder, jsonRequestAs(tc.caller, http.MethodPost, "/invitations", tc.body))

			if recorder.Code != tc.want {
				t.Errorf("status = %d, want %d: %q", recorder.Code, tc.want, recorder.Body.String())
			}
		})
	}

	// Only the three accepted bodies produced a row: a refused invitation must
	// not leave a usable token behind.
	var stored int
	if err := db.QueryRow(`SELECT COUNT(*) FROM invitations WHERE organisation_id = $1`, organisationId).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != 3 {
		t.Errorf("%d invitations were created, want the 3 valid ones", stored)
	}
}

// The invitation that comes back is what the console shows and mails on, and the
// token in it is the credential. An absent role has to default to member -
// leaving it blank would store a role that fails every later comparison - and
// the expiry has to be set, because acceptance refuses an expired invite and a
// zero time is always expired.
func TestCreateInvitationDefaultsAndExpiry(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_invitation_defaults_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	before := time.Now()
	recorder := httptest.NewRecorder()
	CreateInvitation(db)(recorder, jsonRequestAs(ownerId, http.MethodPost, "/invitations", `{"email":"new@acme.example"}`))

	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201: %q", recorder.Code, recorder.Body.String())
	}

	var invitation types.Invitation
	decodeJSON(t, recorder, &invitation)

	if invitation.Role != types.RoleMember {
		t.Errorf("role = %q, want the member default", invitation.Role)
	}
	if invitation.Email != "new@acme.example" {
		t.Errorf("email = %q", invitation.Email)
	}
	if invitation.Status != "pending" {
		t.Errorf("status = %q, want pending", invitation.Status)
	}
	if invitation.Token == "" {
		t.Fatal("the invitation carries no token, so nobody can accept it")
	}
	if invitation.OrganisationName != "acme" {
		t.Errorf("organisation_name = %q, want the inviting organisation so the accept page can name it", invitation.OrganisationName)
	}
	if invitation.TeamId != nil {
		t.Errorf("team_id = %v, want null when none was asked for", invitation.TeamId)
	}

	if invitation.ExpiresAt.Before(before.Add(invitationTTL - time.Minute)) {
		t.Errorf("expires_at = %v, want roughly %v out", invitation.ExpiresAt, invitationTTL)
	}
	if invitation.ExpiresAt.After(time.Now().Add(invitationTTL + time.Minute)) {
		t.Errorf("expires_at = %v, later than the configured TTL", invitation.ExpiresAt)
	}

	// Two invitations must not share a token: the token is the only thing
	// distinguishing one invite from another on the accept route.
	second := httptest.NewRecorder()
	CreateInvitation(db)(second, jsonRequestAs(ownerId, http.MethodPost, "/invitations", `{"email":"other@acme.example"}`))
	var other types.Invitation
	decodeJSON(t, second, &other)
	if other.Token == invitation.Token {
		t.Error("two invitations were issued the same token")
	}
}

// The pending list is what the console's members page shows next to the roster.
// It is manager-only, paginated in the Page<T> envelope, and must not carry a
// revoked invite - a revoked one still has a live-looking token in the row.
func TestListInvitationsShowsOnlyPendingOnesInTheOrganisation(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_list_invitations_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	otherOrg := newOrganisation(t, db, "globex")
	otherOwner := newUser(t, db, otherOrg, "owner@globex.example", types.RoleOwner)

	create := func(email string) types.Invitation {
		t.Helper()

		invitation, err := queries.CreateInvitation(t.Context(), db, queries.CreateInvitationParams{
			OrganisationId:  organisationId,
			Email:           email,
			Role:            types.RoleMember,
			Token:           "token-" + email,
			InvitedByUserId: ownerId,
			ExpiresAt:       time.Now().Add(invitationTTL),
		})
		if err != nil {
			t.Fatal(err)
		}

		return invitation
	}

	first := create("one@acme.example")
	create("two@acme.example")
	create("three@acme.example")

	if err := queries.RevokeInvitation(t.Context(), db, first.Id, organisationId); err != nil {
		t.Fatal(err)
	}

	read := func(caller uuid.UUID, query string) map[string]any {
		t.Helper()

		recorder := httptest.NewRecorder()
		ListInvitations(db)(recorder, requestAs(caller, http.MethodGet, "/invitations"+query, nil))

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %q", recorder.Code, recorder.Body.String())
		}
		var envelope map[string]any
		decodeJSON(t, recorder, &envelope)

		return envelope
	}

	mine := read(ownerId, "")
	if mine["total"] != float64(2) {
		t.Errorf("total = %v, want the two still-pending invitations", mine["total"])
	}

	paged := read(ownerId, "?page=1&limit=1")
	if items, ok := paged["items"].([]any); !ok || len(items) != 1 {
		t.Errorf("page holds %v, want one invitation", paged["items"])
	}
	if paged["total"] != float64(2) {
		t.Errorf("the paged total is %v, want the full match count", paged["total"])
	}

	// A neighbouring tenant sees none of them, and sees an empty list rather
	// than a null.
	theirs := read(otherOwner, "")
	if theirs["total"] != float64(0) {
		t.Errorf("a neighbouring tenant sees %v invitations", theirs["total"])
	}
	if items, ok := theirs["items"].([]any); !ok || len(items) != 0 {
		t.Errorf("items = %v, want an empty array", theirs["items"])
	}
}

// Revoking is how a mis-sent invitation is taken back, and the token stays in
// the row afterwards - only the status stops it being accepted. Scoped to the
// organisation, so a neighbouring tenant guessing an id cannot cancel a pending
// invite it cannot see.
func TestRevokeInvitation(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_revoke_invitation_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)
	otherOrg := newOrganisation(t, db, "globex")
	otherOwner := newUser(t, db, otherOrg, "owner@globex.example", types.RoleOwner)

	invitation, err := queries.CreateInvitation(t.Context(), db, queries.CreateInvitationParams{
		OrganisationId:  organisationId,
		Email:           "new@acme.example",
		Role:            types.RoleMember,
		Token:           "a-token",
		InvitedByUserId: ownerId,
		ExpiresAt:       time.Now().Add(invitationTTL),
	})
	if err != nil {
		t.Fatal(err)
	}

	status := func() string {
		t.Helper()

		var status string
		if err := db.QueryRow(`SELECT status FROM invitations WHERE id = $1`, invitation.Id).Scan(&status); err != nil {
			t.Fatal(err)
		}

		return status
	}

	t.Run("malformed id", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		RevokeInvitation(db)(recorder, withVars(jsonRequestAs(ownerId, http.MethodDelete, "/invitations/x", ""), map[string]string{"invitation_id": "not-a-uuid"}))

		if recorder.Code != http.StatusBadRequest {
			t.Errorf("status = %d, want 400", recorder.Code)
		}
	})

	t.Run("another tenant", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		RevokeInvitation(db)(recorder, withVars(jsonRequestAs(otherOwner, http.MethodDelete, "/invitations/x", ""), map[string]string{"invitation_id": invitation.Id.String()}))

		if got := status(); got != "pending" {
			t.Errorf("another tenant revoked the invitation (status = %q)", got)
		}
	})

	t.Run("the inviting organisation", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		RevokeInvitation(db)(recorder, withVars(jsonRequestAs(ownerId, http.MethodDelete, "/invitations/x", ""), map[string]string{"invitation_id": invitation.Id.String()}))

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
		}
		if got := status(); got != "revoked" {
			t.Errorf("status = %q, want revoked", got)
		}
	})
}

// The preview is the one public route in the package: the accept page calls it
// before the visitor has a session, so the token in the URL is the only
// authentication. An unknown token has to 404 rather than reveal anything, and
// the empty token - which is what a request with no path variable produces -
// must not match a row.
func TestGetInvitationByToken(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_preview_invitation_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	invitation, err := queries.CreateInvitation(t.Context(), db, queries.CreateInvitationParams{
		OrganisationId:  organisationId,
		Email:           "new@acme.example",
		Role:            types.RoleAdmin,
		Token:           "the-token",
		InvitedByUserId: ownerId,
		ExpiresAt:       time.Now().Add(invitationTTL),
	})
	if err != nil {
		t.Fatal(err)
	}

	t.Run("unknown token", func(t *testing.T) {

		for _, token := range []string{"nope", "", "the-token "} {
			recorder := httptest.NewRecorder()
			GetInvitation(db)(recorder, withVars(httptest.NewRequest(http.MethodGet, "/invitations/x", nil), map[string]string{"token": token}))

			if recorder.Code != http.StatusNotFound {
				t.Errorf("token %q: status = %d, want 404", token, recorder.Code)
			}
		}
	})

	t.Run("the real token", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		GetInvitation(db)(recorder, withVars(httptest.NewRequest(http.MethodGet, "/invitations/x", nil), map[string]string{"token": "the-token"}))

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
		}

		var preview types.Invitation
		decodeJSON(t, recorder, &preview)
		if preview.Id != invitation.Id {
			t.Errorf("id = %v, want the invited row", preview.Id)
		}
		// The whole point of the preview: the page has to be able to say which
		// organisation and role the visitor is being offered.
		if preview.OrganisationName != "acme" {
			t.Errorf("organisation_name = %q, want acme", preview.OrganisationName)
		}
		if preview.Role != types.RoleAdmin {
			t.Errorf("role = %q, want the invited role", preview.Role)
		}
	})
}

// KNOWN GAP, not a specification: GetInvitation reads the row by token with no
// status or expiry filter, so a revoked or already-accepted invitation still
// previews as a live offer. The token is not disclosed by this - the caller
// already had it - but the accept page renders "join acme" for an invite that
// AcceptInvitation will then refuse, which reads to the visitor as a broken
// product rather than a withdrawn invitation. Unskip once the query filters on
// status = 'pending' AND expires_at > now().
func TestGetInvitationHidesARevokedInvitation(t *testing.T) {

	t.Skip("known gap: GetInvitationByToken does not filter on status or expiry, so a revoked invitation still previews")

	db := handlerTestDB(t, "konfig_handlers_preview_revoked_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	invitation, err := queries.CreateInvitation(t.Context(), db, queries.CreateInvitationParams{
		OrganisationId:  organisationId,
		Email:           "new@acme.example",
		Role:            types.RoleMember,
		Token:           "revoked-token",
		InvitedByUserId: ownerId,
		ExpiresAt:       time.Now().Add(invitationTTL),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := queries.RevokeInvitation(t.Context(), db, invitation.Id, organisationId); err != nil {
		t.Fatal(err)
	}

	recorder := httptest.NewRecorder()
	GetInvitation(db)(recorder, withVars(httptest.NewRequest(http.MethodGet, "/invitations/x", nil), map[string]string{"token": "revoked-token"}))

	if recorder.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404 for a revoked invitation", recorder.Code)
	}
}

// Accepting is the one handler that moves a user between organisations, so the
// tokens it refuses matter as much as the one it accepts. A revoked or expired
// token must not move anybody, and the refusal has to come before the session
// cookie is re-minted - a user handed a cookie for an organisation they were not
// joined to would see an empty console and no way to explain it.
func TestAcceptInvitationRefusesTokensThatAreNoLongerValid(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_accept_invalid_test")
	cfg := variables.ServerServiceConfiguration{JwtSigningToken: "secret", JwtTokenExpiry: 1}

	acme := newOrganisation(t, db, "acme")
	acmeOwner := newUser(t, db, acme, "owner@acme.example", types.RoleOwner)

	globex := newOrganisation(t, db, "globex")
	newUser(t, db, globex, "owner@globex.example", types.RoleOwner)
	visitorId := newUser(t, db, globex, "visitor@globex.example", types.RoleMember)

	issue := func(token string, expiresAt time.Time) types.Invitation {
		t.Helper()

		invitation, err := queries.CreateInvitation(t.Context(), db, queries.CreateInvitationParams{
			OrganisationId:  acme,
			Email:           "visitor@globex.example",
			Role:            types.RoleMember,
			Token:           token,
			InvitedByUserId: acmeOwner,
			ExpiresAt:       expiresAt,
		})
		if err != nil {
			t.Fatal(err)
		}

		return invitation
	}

	revoked := issue("revoked", time.Now().Add(invitationTTL))
	if err := queries.RevokeInvitation(t.Context(), db, revoked.Id, acme); err != nil {
		t.Fatal(err)
	}
	issue("expired", time.Now().Add(-time.Hour))

	for _, token := range []string{"unknown", "revoked", "expired"} {
		t.Run(token, func(t *testing.T) {

			request := withVars(jsonRequestAs(visitorId, http.MethodPost, "/invitations/x/accept", ""), map[string]string{"token": token})
			recorder := httptest.NewRecorder()

			AcceptInvitation(cfg, db)(recorder, request)

			if recorder.Code != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", recorder.Code)
			}
			for _, cookie := range recorder.Result().Cookies() {
				if cookie.Name == "Authorization" && cookie.Value != "" {
					t.Error("a refused acceptance still re-minted the session cookie")
				}
			}

			var organisation uuid.UUID
			if err := db.QueryRow(`SELECT organisation_id FROM users WHERE id = $1`, visitorId).Scan(&organisation); err != nil {
				t.Fatal(err)
			}
			if organisation != globex {
				t.Fatalf("the visitor was moved to %v on a refused token", organisation)
			}
		})
	}
}

// The acceptance that works: the user changes organisation and role in one
// transaction, and the cookie is re-minted so the console does not spend the
// rest of the session showing the organisation they just left. The invitation is
// marked accepted, which is what stops the same link being used twice.
func TestAcceptInvitationMovesTheUserAndRemintsTheSession(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_accept_ok_test")
	cfg := variables.ServerServiceConfiguration{JwtSigningToken: "secret", JwtTokenExpiry: 1}

	acme := newOrganisation(t, db, "acme")
	acmeOwner := newUser(t, db, acme, "owner@acme.example", types.RoleOwner)
	teamId, err := queries.CreateTeam(t.Context(), db, acme, "platform")
	if err != nil {
		t.Fatal(err)
	}

	globex := newOrganisation(t, db, "globex")
	newUser(t, db, globex, "owner@globex.example", types.RoleOwner)
	visitorId := newUser(t, db, globex, "visitor@globex.example", types.RoleMember)

	if _, err := queries.CreateInvitation(t.Context(), db, queries.CreateInvitationParams{
		OrganisationId:  acme,
		Email:           "visitor@globex.example",
		Role:            types.RoleAdmin,
		TeamId:          &teamId,
		Token:           "live-token",
		InvitedByUserId: acmeOwner,
		ExpiresAt:       time.Now().Add(invitationTTL),
	}); err != nil {
		t.Fatal(err)
	}

	request := withVars(jsonRequestAs(visitorId, http.MethodPost, "/invitations/x/accept", ""), map[string]string{"token": "live-token"})
	recorder := httptest.NewRecorder()

	AcceptInvitation(cfg, db)(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
	}

	var (
		organisation uuid.UUID
		role         string
	)
	err = db.QueryRow(`SELECT organisation_id, role FROM users WHERE id = $1`, visitorId).Scan(&organisation, &role)
	if err != nil {
		t.Fatal(err)
	}
	if organisation != acme {
		t.Errorf("the user is in %v, want the inviting organisation", organisation)
	}
	if role != types.RoleAdmin {
		t.Errorf("role = %q, want the invited role", role)
	}

	if member, err := queries.IsTeamMember(t.Context(), db, teamId, visitorId); err != nil || !member {
		t.Error("the invited team was not joined")
	}

	var status string
	if err := db.QueryRow(`SELECT status FROM invitations WHERE token = 'live-token'`).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "accepted" {
		t.Errorf("status = %q, want accepted so the link cannot be reused", status)
	}

	// The re-minted cookie has to carry the new organisation, or every request
	// the console makes next is scoped to the old one until the user re-logs in.
	var authorization string
	for _, cookie := range recorder.Result().Cookies() {
		if cookie.Name == "Authorization" {
			authorization = cookie.Value
		}
	}
	if authorization == "" {
		t.Fatal("no session cookie was re-minted")
	}

	replay := httptest.NewRecorder()
	AcceptInvitation(cfg, db)(replay, withVars(jsonRequestAs(visitorId, http.MethodPost, "/invitations/x/accept", ""), map[string]string{"token": "live-token"}))
	if replay.Code != http.StatusBadRequest {
		t.Errorf("replaying the accepted token returned %d, want 400", replay.Code)
	}
}
