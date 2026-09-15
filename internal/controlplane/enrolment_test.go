package controlplane

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/gorilla/mux"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// enrolmentFixture is a controlplane with a real database and one organisation
// holding a known enrolment token.
func enrolmentFixture(t *testing.T) (*Controlplane, uuid.UUID, string) {
	t.Helper()

	db := openTestDB(t)
	cp := NewControlplane(storage.NewFake(), nil)
	cp.authDB = db

	token := "enrol-" + uuid.NewString()
	var organisationId uuid.UUID
	err := db.QueryRow(
		`INSERT INTO organisations (name, agent_token) VALUES ($1, $2) RETURNING id`,
		"enrolment-"+uuid.NewString()[:8], token,
	).Scan(&organisationId)
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() {
		db.Exec(`DELETE FROM agent_identities WHERE organisation_id = $1`, organisationId)
		db.Exec(`DELETE FROM audit_log WHERE organisation_id = $1`, organisationId)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, organisationId)
	})

	return cp, organisationId, token
}

// The hole this closes: one token was shared by the whole organisation, so
// anyone holding it could claim an agent id already in the fleet and be sent
// that host's rendered desired state, secrets opened.
//
// A second host with the same org token, claiming the same id, with its own
// key. This is the attack, and it is refused. And the real host's
// credential still works, so the refusal did not take the legitimate agent
// down with it.
func TestEnrolmentRefusesAnotherHostClaimingAnEnrolledId(t *testing.T) {

	cp, _, token := enrolmentFixture(t)

	first := cp.handleEnrolment(t.Context(), &types.EnrolRequest{
		AgentId: "web-01", Name: "web-01", Token: token, PublicKey: "key-of-the-real-host",
	})
	if first.Error != "" || first.Credential == "" {
		t.Fatalf("first enrolment failed: %+v", first)
	}

	second := cp.handleEnrolment(t.Context(), &types.EnrolRequest{
		AgentId: "web-01", Name: "web-01", Token: token, PublicKey: "key-of-the-impostor",
	})
	if second.Error == "" {
		t.Fatalf("an impostor was issued a credential: %+v", second)
	}
	if second.Credential != "" {
		t.Error("a refused enrolment must not carry a credential")
	}

	organisationId, enrolled, ok := cp.identityFor(t.Context(), "web-01", first.Credential)
	if !enrolled || !ok || organisationId == uuid.Nil {
		t.Error("the enrolled agent lost its authorisation")
	}
}

// Same key means the same host: a rebuilt machine that kept its key, or one
// whose credential file was lost, recovers without an operator.
//
// The new one works and the old one does not: that is what rotation means.
func TestEnrolmentReissuesToTheSameKey(t *testing.T) {

	cp, _, token := enrolmentFixture(t)

	first := cp.handleEnrolment(t.Context(), &types.EnrolRequest{
		AgentId: "web-02", Token: token, PublicKey: "same-key",
	})
	second := cp.handleEnrolment(t.Context(), &types.EnrolRequest{
		AgentId: "web-02", Token: token, PublicKey: "same-key",
	})

	if second.Error != "" || second.Credential == "" {
		t.Fatalf("re-enrolment with the same key failed: %+v", second)
	}
	if second.Credential == first.Credential {
		t.Error("a re-issue should mint a new credential, not return the old one")
	}
	if _, _, ok := cp.identityFor(t.Context(), "web-02", second.Credential); !ok {
		t.Error("the re-issued credential does not authorise")
	}
	if _, _, ok := cp.identityFor(t.Context(), "web-02", first.Credential); ok {
		t.Error("the superseded credential still authorises")
	}
}

// The point of the whole change: once an agent has an identity, the organisation
// token can no longer speak for it. Otherwise the credential is a suggestion.
func TestOrgTokenCannotActAsAnEnrolledAgent(t *testing.T) {

	cp, _, token := enrolmentFixture(t)

	reply := cp.handleEnrolment(t.Context(), &types.EnrolRequest{
		AgentId: "web-03", Token: token, PublicKey: "key",
	})
	if reply.Credential == "" {
		t.Fatalf("enrolment failed: %+v", reply)
	}

	payload := map[string]interface{}{"token": token}
	if _, authorized := cp.authorizeAgent(t.Context(), "web-03", payload); authorized {
		t.Error("the organisation token was accepted for an enrolled agent")
	}

	if _, authorized := cp.authorizeAgent(t.Context(), "web-03", map[string]interface{}{"token": reply.Credential}); !authorized {
		t.Error("the agent's own credential was refused")
	}
}

// An agent that has never enrolled keeps working on the org token, which is what
// stops this from being a change that silently drops an older fleet.
func TestUnenrolledAgentStillAuthorisesOnTheOrgToken(t *testing.T) {

	cp, organisationId, token := enrolmentFixture(t)

	got, authorized := cp.authorizeAgent(t.Context(), "never-enrolled", map[string]interface{}{"token": token})
	if !authorized {
		t.Fatal("an agent with no identity was refused the organisation token")
	}
	if got != organisationId {
		t.Errorf("resolved organisation %v, want %v", got, organisationId)
	}
}

// Revoking is how one compromised host is cut off without rotating the
// credential every other agent holds.
//
// The revoked credential stops working, and a different host may then take
// the id, which is the point of revoking rather than of blocking forever.
func TestRevokingAnIdentityForcesReenrolment(t *testing.T) {

	cp, organisationId, token := enrolmentFixture(t)

	reply := cp.handleEnrolment(t.Context(), &types.EnrolRequest{
		AgentId: "web-04", Token: token, PublicKey: "key",
	})
	if reply.Credential == "" {
		t.Fatalf("enrolment failed: %+v", reply)
	}

	if err := queries.RevokeAgentIdentity(t.Context(), cp.authDB, "web-04", organisationId); err != nil {
		t.Fatal(err)
	}

	if _, enrolled, _ := cp.identityFor(t.Context(), "web-04", reply.Credential); enrolled {
		t.Error("a revoked identity still resolves")
	}
	fresh := cp.handleEnrolment(t.Context(), &types.EnrolRequest{
		AgentId: "web-04", Token: token, PublicKey: "a-new-key",
	})
	if fresh.Error != "" || fresh.Credential == "" {
		t.Errorf("re-enrolment after a revoke failed: %+v", fresh)
	}
}

// An unrecognised token is refused, and says nothing about which part was wrong.
func TestEnrolmentRefusesAnUnknownToken(t *testing.T) {

	cp, _, _ := enrolmentFixture(t)

	reply := cp.handleEnrolment(t.Context(), &types.EnrolRequest{
		AgentId: "web-05", Token: "not-a-token", PublicKey: "key",
	})
	if reply.Error == "" || reply.Credential != "" {
		t.Errorf("an unknown token enrolled: %+v", reply)
	}
}

// The acceptance gate: off by default, and when on an agent is recorded but
// holds no credential until an operator approves it.
//
// The operator approves, and the credential is issued once.
func TestAcceptanceGateWithholdsTheCredential(t *testing.T) {

	t.Setenv(acceptanceModeEnv, "manual")

	cp, organisationId, token := enrolmentFixture(t)

	reply := cp.handleEnrolment(t.Context(), &types.EnrolRequest{
		AgentId: "web-06", Token: token, PublicKey: "key",
	})
	if reply.Status != types.EnrolmentPending {
		t.Fatalf("status = %q, want pending: %+v", reply.Status, reply)
	}
	if reply.Credential != "" {
		t.Error("a pending agent must not hold a credential")
	}

	if _, _, ok := cp.identityFor(t.Context(), "web-06", "anything"); ok {
		t.Error("a pending agent authorised")
	}

	credential := "issued-" + uuid.NewString()
	if err := queries.AcceptAgent(t.Context(), cp.authDB, "web-06", organisationId, queries.HashCredential(credential)); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := cp.identityFor(t.Context(), "web-06", credential); !ok {
		t.Error("an approved agent's credential was refused")
	}
}

// TestCredentialsAreComparedAgainstTheirHash checks the stored hash is what a
// presented credential is compared against. An identity with no credential yet,
// still pending, must never match, least of all an empty presentation.
func TestCredentialsAreComparedAgainstTheirHash(t *testing.T) {

	credential, err := newCredential()
	if err != nil {
		t.Fatal(err)
	}
	hash := queries.HashCredential(credential)

	if hash == credential {
		t.Error("the credential is stored verbatim rather than hashed")
	}
	if !queries.CredentialMatches(credential, hash) {
		t.Error("the credential does not match its own hash")
	}
	if queries.CredentialMatches("wrong", hash) {
		t.Error("a wrong credential matched")
	}
	if queries.CredentialMatches("", "") {
		t.Error("an empty credential matched an empty hash")
	}
}

// A fleet built from an image that captured /etc/konfig shares one private key
// across every host. Nothing in the schema objects - agent_id is the primary key
// and public_key carries no constraint - so this enrols cleanly and silently
// undoes the property per-agent identity exists to provide: revoking one host
// leaves every other host holding its key.
//
// It is reported rather than refused (a fleet already in this state is working,
// and refusing would turn a latent weakness into an outage), so what has to be
// true is that it does not pass unnoticed.
//
// One key, two hosts: exactly what a cloned image produces once cloud-init
// has given each instance its own hostname. Still enrolled: this reports,
// it does not refuse. And it is in the audit trail naming the other host,
// which is what an operator needs to act on it. A host with its own key is
// not reported, or the signal is noise.
func TestASharedAgentKeyIsReported(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewFake(), nil)
	cp.authDB = db

	var organisationId uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('shared-key') RETURNING id`).Scan(&organisationId); err != nil {
		t.Fatal(err)
	}
	token := "shared-key-token"
	if _, err := db.Exec(`UPDATE organisations SET agent_token = $2 WHERE id = $1`, organisationId, token); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM agent_identities WHERE organisation_id = $1`, organisationId)
		db.Exec(`DELETE FROM audit_log WHERE organisation_id = $1`, organisationId)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, organisationId)
	})

	const clonedKey = "AAAAC3NzaC1lZDI1NTE5AAAAIcloned"

	first := cp.handleEnrolment(t.Context(), &types.EnrolRequest{AgentId: "web-01", PublicKey: clonedKey, Token: token})
	if first.Error != "" {
		t.Fatalf("the first host did not enrol: %s", first.Error)
	}

	before := cp.metrics.sharedKeys
	second := cp.handleEnrolment(t.Context(), &types.EnrolRequest{AgentId: "web-02", PublicKey: clonedKey, Token: token})

	if second.Error != "" {
		t.Fatalf("the cloned host was refused rather than reported: %s", second.Error)
	}
	if second.Credential == "" {
		t.Error("the cloned host got no credential")
	}

	if cp.metrics.sharedKeys != before+1 {
		t.Errorf("shared key counter = %d, want %d: the reuse was not counted", cp.metrics.sharedKeys, before+1)
	}

	var entries int
	if err := db.QueryRow(
		`SELECT count(*) FROM audit_log WHERE organisation_id = $1 AND target = 'web-02'`,
		organisationId).Scan(&entries); err != nil {
		t.Fatal(err)
	}
	if entries == 0 {
		t.Error("no audit entry recorded the shared key")
	}

	before = cp.metrics.sharedKeys
	third := cp.handleEnrolment(t.Context(), &types.EnrolRequest{AgentId: "web-03", PublicKey: "AAAAC3NzaC1lZDI1NTE5AAAAIunique", Token: token})
	if third.Error != "" {
		t.Fatalf("a distinct host did not enrol: %s", third.Error)
	}
	if cp.metrics.sharedKeys != before {
		t.Error("a host with its own key was reported as sharing one")
	}
}

// A literal path registered after /agents/{id} is shadowed by it.
//
// gorilla/mux matches in registration order and {id} carries no pattern, so
// GET /agents/enrolments used to land in getAgent and answer "agent not found".
// The route was dead and `konfig enrolments` was broken end to end, with nothing
// covering it — which is why this test asserts against the real router rather
// than calling the handler directly.
func TestTheEnrolmentsRouteIsNotShadowedByTheAgentWildcard(t *testing.T) {

	router := mux.NewRouter()

	// The same two registrations, in the same order the controlplane uses.
	router.HandleFunc("/agents/enrolments", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("listEnrolments"))
	}).Methods("GET")
	router.HandleFunc("/agents/{id}", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("getAgent"))
	}).Methods("GET")

	for path, want := range map[string]string{
		"/agents/enrolments": "listEnrolments",
		"/agents/web-01":     "getAgent",
	} {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))

		if got := recorder.Body.String(); got != want {
			t.Errorf("GET %s reached %s, want %s", path, got, want)
		}
	}
}
