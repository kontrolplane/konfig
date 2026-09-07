package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// GET /user is the first call the console makes after a login, and it decides
// what the whole session believes about the caller. A token that is validly
// signed for a user who no longer exists - a reset database, an ejected member,
// a token from another deployment - has to come back as 401 so the client
// re-authenticates. Anything else, a 500 in particular, puts the console in a
// retry loop it cannot escape.
func TestGetUserAnswersUnauthorizedForAMissingUser(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_get_user_test")

	recorder := httptest.NewRecorder()
	GetUser(db)(recorder, requestAs(uuid.New(), http.MethodGet, "/user", nil))

	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401 for a token naming no user", recorder.Code)
	}

	// The same for a request the middleware never populated: uuid.Nil is what
	// GetUserIdentifier returns for an absent or malformed claim.
	recorder = httptest.NewRecorder()
	GetUser(db)(recorder, requestAs(uuid.Nil, http.MethodGet, "/user", nil))

	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401 for a request with no user claim", recorder.Code)
	}
}

// The record the console renders the account menu and permission checks from.
// The role in particular is authorisation state the client mirrors, and the
// organisation id is what every later read is scoped by, so both have to be the
// stored values rather than whatever the token happened to carry.
func TestGetUserReturnsTheStoredRecord(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_get_user_ok_test")

	organisationId := newOrganisation(t, db, "acme")
	userId := newUser(t, db, organisationId, "person@acme.example", types.RoleAdmin)

	recorder := httptest.NewRecorder()
	GetUser(db)(recorder, requestAs(userId, http.MethodGet, "/user", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
	}

	var user types.User
	decodeJSON(t, recorder, &user)

	if user.Id != userId {
		t.Errorf("id = %v, want %v", user.Id, userId)
	}
	if user.OrganisationId != organisationId {
		t.Errorf("organisation_id = %v, want %v", user.OrganisationId, organisationId)
	}
	if user.Email != "person@acme.example" {
		t.Errorf("email = %q", user.Email)
	}
	if user.Role != types.RoleAdmin {
		t.Errorf("role = %q, want the stored role", user.Role)
	}
}

// A profile update is a partial PATCH: each control on the settings page sends
// only its own field, and an absent field must be left alone rather than blanked.
// The handler decodes straight into the query's params struct, where the pointer
// fields are what carry "not sent" - a change to non-pointer fields there would
// silently clear a name every time the colour picker was used.
func TestUpdateUserAppliesOnlyTheFieldsSent(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_update_user_test")
	cfg := variables.ServerServiceConfiguration{JwtSigningToken: "secret", JwtTokenExpiry: 1}

	organisationId := newOrganisation(t, db, "acme")
	userId := newUser(t, db, organisationId, "person@acme.example", types.RoleOwner)

	if _, err := db.Exec(`UPDATE users SET first_name = 'Ada', last_name = 'Lovelace' WHERE id = $1`, userId); err != nil {
		t.Fatal(err)
	}

	recorder := httptest.NewRecorder()
	UpdateUser(cfg, db)(recorder, jsonRequestAs(userId, http.MethodPatch, "/user", `{"avatar_color":"#ff0000"}`))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
	}

	var user types.User
	decodeJSON(t, recorder, &user)
	if user.AvatarColor != "#ff0000" {
		t.Errorf("avatar_color = %q, want the value sent", user.AvatarColor)
	}
	if user.FirstName != "Ada" || user.LastName != "Lovelace" {
		t.Errorf("the name became %q %q; an unsent field was overwritten", user.FirstName, user.LastName)
	}
}

// The name lives in the JWT, so a changed name that is not re-minted into the
// cookie shows the old one in the account menu until the next login. The
// re-minted token has to be a valid one under the configured secret, and it has
// to carry the new name - a cookie that fails to parse would log the user out
// on their next request, which is a worse outcome than a stale name.
func TestUpdateUserRemintsTheSessionCookieWithTheNewName(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_update_user_cookie_test")
	cfg := variables.ServerServiceConfiguration{JwtSigningToken: "secret", JwtTokenExpiry: 1}

	organisationId := newOrganisation(t, db, "acme")
	userId := newUser(t, db, organisationId, "person@acme.example", types.RoleOwner)

	recorder := httptest.NewRecorder()
	UpdateUser(cfg, db)(recorder, jsonRequestAs(userId, http.MethodPatch, "/user", `{"first_name":"Grace","last_name":"Hopper"}`))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
	}

	var authorization string
	for _, cookie := range recorder.Result().Cookies() {
		if cookie.Name == "Authorization" {
			authorization = cookie.Value
		}
	}
	if authorization == "" {
		t.Fatal("no session cookie was re-minted; the account menu keeps the old name until re-login")
	}

	parsed, err := jwt.Parse(authorization, func(*jwt.Token) (any, error) { return []byte("secret"), nil })
	if err != nil {
		t.Fatalf("the re-minted cookie does not validate, so the next request is a 401: %v", err)
	}
	claims := parsed.Claims.(jwt.MapClaims)
	if claims["first_name"] != "Grace" || claims["last_name"] != "Hopper" {
		t.Errorf("the re-minted token carries %v %v, want the updated name", claims["first_name"], claims["last_name"])
	}
	if claims["user_id"] != userId.String() {
		t.Errorf("user_id = %v, want the caller", claims["user_id"])
	}
	if claims["organisation_id"] != organisationId.String() {
		t.Errorf("organisation_id = %v, want the caller's organisation", claims["organisation_id"])
	}
}

// A malformed body is refused before the update runs. Without the check the
// decode error would fall through to an UPDATE with every field nil, which
// changes nothing but answers 200 - a save button that reports success and
// discards the edit.
func TestUpdateUserRejectsAMalformedBody(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_update_user_bad_test")
	cfg := variables.ServerServiceConfiguration{JwtSigningToken: "secret", JwtTokenExpiry: 1}

	organisationId := newOrganisation(t, db, "acme")
	userId := newUser(t, db, organisationId, "person@acme.example", types.RoleOwner)

	for _, body := range []string{`{"first_name":`, `not json`, `{"first_name":42}`} {
		recorder := httptest.NewRecorder()
		UpdateUser(cfg, db)(recorder, jsonRequestAs(userId, http.MethodPatch, "/user", body))

		if recorder.Code != http.StatusBadRequest {
			t.Errorf("body %q: status = %d, want 400", body, recorder.Code)
		}
		for _, cookie := range recorder.Result().Cookies() {
			if cookie.Name == "Authorization" && cookie.Value != "" {
				t.Errorf("body %q: a refused update still re-minted the session", body)
			}
		}
	}
}

// A user updates their own record and nothing else: the id comes from the token,
// never from the body or the path. Sending somebody else's id in the body must
// change nothing - this is the whole authorisation model of the route, and it
// works by the id simply not being readable from the request.
func TestUpdateUserCannotTargetAnotherUser(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_update_user_target_test")
	cfg := variables.ServerServiceConfiguration{JwtSigningToken: "secret", JwtTokenExpiry: 1}

	organisationId := newOrganisation(t, db, "acme")
	callerId := newUser(t, db, organisationId, "caller@acme.example", types.RoleOwner)
	victimId := newUser(t, db, organisationId, "victim@acme.example", types.RoleMember)

	if _, err := db.Exec(`UPDATE users SET first_name = 'Victim' WHERE id = $1`, victimId); err != nil {
		t.Fatal(err)
	}

	body := `{"id":"` + victimId.String() + `","user_id":"` + victimId.String() + `","first_name":"Rewritten","role":"owner"}`
	recorder := httptest.NewRecorder()
	UpdateUser(cfg, db)(recorder, jsonRequestAs(callerId, http.MethodPatch, "/user", body))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d: %q", recorder.Code, recorder.Body.String())
	}

	var (
		name string
		role string
	)
	if err := db.QueryRow(`SELECT COALESCE(first_name, ''), role FROM users WHERE id = $1`, victimId).Scan(&name, &role); err != nil {
		t.Fatal(err)
	}
	if name != "Victim" {
		t.Errorf("another user's name was rewritten to %q", name)
	}
	if role != types.RoleMember {
		t.Errorf("another user's role became %q; role is not a field this route may set", role)
	}

	// The caller's own record is the one that changed, and their role is
	// untouched too - role changes belong to the organisation routes.
	if err := db.QueryRow(`SELECT COALESCE(first_name, ''), role FROM users WHERE id = $1`, callerId).Scan(&name, &role); err != nil {
		t.Fatal(err)
	}
	if name != "Rewritten" {
		t.Errorf("the caller's name = %q, want the update to have applied to themselves", name)
	}
	if role != types.RoleOwner {
		t.Errorf("the caller's role = %q, want it unchanged by a profile update", role)
	}
}
