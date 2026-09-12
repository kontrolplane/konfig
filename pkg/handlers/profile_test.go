package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The enrolment token is the credential an agent presents to join an
// organisation, and it identifies exactly one. Reading it is open to any member
// - it is what they paste into an agent's configuration - but the read has to be
// scoped, because a token read across the boundary enrols machines into somebody
// else's fleet.
func TestGetAgentTokenIsScopedToTheCallersOrganisation(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_agent_token_read_test")

	acme := newOrganisation(t, db, "acme")
	acmeMember := newUser(t, db, acme, "member@acme.example", types.RoleMember)
	globex := newOrganisation(t, db, "globex")
	globexOwner := newUser(t, db, globex, "owner@globex.example", types.RoleOwner)

	acmeToken, err := queries.RegenerateAgentToken(t.Context(), db, acme)
	if err != nil {
		t.Fatal(err)
	}
	globexToken, err := queries.RegenerateAgentToken(t.Context(), db, globex)
	if err != nil {
		t.Fatal(err)
	}
	if acmeToken == globexToken {
		t.Fatal("two organisations were issued the same enrolment token")
	}

	read := func(userId uuid.UUID) string {
		t.Helper()

		recorder := httptest.NewRecorder()
		GetAgentToken(db)(recorder, requestAs(userId, http.MethodGet, "/agent-token", nil))

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %q", recorder.Code, recorder.Body.String())
		}
		var body map[string]string
		decodeJSON(t, recorder, &body)

		return body["agent_token"]
	}

	if got := read(acmeMember); got != acmeToken {
		t.Errorf("a member read %q, want their own organisation's token", got)
	}
	if got := read(globexOwner); got != globexToken {
		t.Errorf("the neighbouring tenant read %q, want its own token", got)
	}
}

// Regenerating is how a leaked token is taken out of circulation, so it has to
// actually replace the stored one - a call that returned a fresh token without
// storing it would leave the leaked one live while telling the operator it was
// rotated. Manager-only, because it invalidates every un-enrolled agent's
// configuration at once.
func TestRegenerateAgentTokenReplacesTheStoredToken(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_agent_token_rotate_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	original, err := queries.RegenerateAgentToken(t.Context(), db, organisationId)
	if err != nil {
		t.Fatal(err)
	}

	recorder := httptest.NewRecorder()
	RegenerateAgentToken(db)(recorder, jsonRequestAs(ownerId, http.MethodPost, "/agent-token", ""))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
	}

	var body map[string]string
	decodeJSON(t, recorder, &body)
	rotated := body["agent_token"]
	if rotated == "" {
		t.Fatal("the response carries no token")
	}
	if rotated == original {
		t.Fatal("the token did not change; a leaked token would still enrol")
	}

	stored, err := queries.GetAgentToken(t.Context(), db, organisationId)
	if err != nil {
		t.Fatal(err)
	}
	if stored != rotated {
		t.Errorf("the stored token is %q but the caller was handed %q", stored, rotated)
	}

	// The next read agrees with what the rotation returned, which is what the
	// console shows the operator to paste into an agent.
	read := httptest.NewRecorder()
	GetAgentToken(db)(read, requestAs(ownerId, http.MethodGet, "/agent-token", nil))
	var readBack map[string]string
	decodeJSON(t, read, &readBack)
	if readBack["agent_token"] != rotated {
		t.Errorf("read back %q, want %q", readBack["agent_token"], rotated)
	}
}

// The profiles list is what an agent's desired state is assembled from, so an
// organisation with none has to answer an empty array: a null here is both a
// console crash and an ambiguous answer to "is anything configured yet".
func TestListProfilesAnswersAnEmptyArray(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_profiles_empty_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	recorder := httptest.NewRecorder()
	ListProfiles(db)(recorder, requestAs(ownerId, http.MethodGet, "/profiles", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d: %q", recorder.Code, recorder.Body.String())
	}
	if body := recorder.Body.String(); body != "[]\n" {
		t.Errorf("body = %q, want []", body)
	}
}
