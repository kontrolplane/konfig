package queries

import (
	"database/sql"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// identityDB is a throwaway schema with two organisations, for the scoping
// cases: every write below is supposed to refuse a foreign organisation, and a
// test that only ever uses one cannot tell.
func identityDB(t *testing.T) (*sql.DB, uuid.UUID, uuid.UUID) {
	t.Helper()

	db := testDB(t, "konfig_identity_test")

	var mine, theirs uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('mine') RETURNING id`).Scan(&mine); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('theirs') RETURNING id`).Scan(&theirs); err != nil {
		t.Fatal(err)
	}
	return db, mine, theirs
}

// TestEnrolAndReadAnAgentIdentity round-trips one identity. Accepted implies a
// moment it was accepted at, which is what an operator reads when reviewing who
// joined and when.
func TestEnrolAndReadAnAgentIdentity(t *testing.T) {

	db, mine, _ := identityDB(t)

	err := EnrolAgent(t.Context(), db, EnrolAgentParams{
		AgentId:        "web-01",
		OrganisationId: mine,
		PublicKey:      "public-key",
		CredentialHash: HashCredential("secret"),
		Status:         types.EnrolmentAccepted,
	})
	if err != nil {
		t.Fatal(err)
	}

	record, err := GetAgentIdentity(t.Context(), db, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if record.OrganisationId != mine || record.PublicKey != "public-key" {
		t.Errorf("identity = %+v, want the enrolled one", record)
	}
	if record.Status != types.EnrolmentAccepted {
		t.Errorf("status = %q, want accepted", record.Status)
	}
	if record.AcceptedAt == nil {
		t.Error("an accepted identity has no accepted_at")
	}
	if !CredentialMatches("secret", record.CredentialHash) {
		t.Error("the stored hash does not match the credential it was made from")
	}
}

// An agent id is unique across the deployment: the second enrolment of one id
// must fail rather than overwrite, because overwriting is exactly the
// impersonation the identity exists to prevent.
//
// Not even from another organisation: an id is a hostname, and two tenants
// sharing one is a collision to refuse, not to resolve silently.
func TestEnrolAgentRefusesADuplicateId(t *testing.T) {

	db, mine, theirs := identityDB(t)

	params := EnrolAgentParams{
		AgentId: "web-01", OrganisationId: mine,
		PublicKey: "key", CredentialHash: HashCredential("a"), Status: types.EnrolmentAccepted,
	}
	if err := EnrolAgent(t.Context(), db, params); err != nil {
		t.Fatal(err)
	}

	if err := EnrolAgent(t.Context(), db, params); err == nil {
		t.Error("the same id enrolled twice")
	}

	foreign := params
	foreign.OrganisationId = theirs
	foreign.PublicKey = "another-key"
	if err := EnrolAgent(t.Context(), db, foreign); err == nil {
		t.Error("another organisation took an id already enrolled")
	}
}

func TestGetAgentIdentityReportsNoRowsForAStranger(t *testing.T) {

	db, _, _ := identityDB(t)

	_, err := GetAgentIdentity(t.Context(), db, "never-seen")
	if !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("err = %v, want sql.ErrNoRows so the caller can tell 'never enrolled' from a failure", err)
	}
}

// Accepting is scoped to the organisation and conditional on the row still being
// pending, so two approvals cannot issue two live credentials for one agent.
//
// Another organisation cannot approve it. A second approval finds nothing
// pending, so it cannot mint a rival credential for an agent already live.
func TestAcceptAgentIsScopedAndOnlyOnce(t *testing.T) {

	db, mine, theirs := identityDB(t)

	err := EnrolAgent(t.Context(), db, EnrolAgentParams{
		AgentId: "web-01", OrganisationId: mine,
		PublicKey: "key", Status: types.EnrolmentPending,
	})
	if err != nil {
		t.Fatal(err)
	}

	if err := AcceptAgent(t.Context(), db, "web-01", theirs, HashCredential("theirs")); err == nil {
		t.Error("a foreign organisation approved an agent")
	}

	if err := AcceptAgent(t.Context(), db, "web-01", mine, HashCredential("first")); err != nil {
		t.Fatal(err)
	}
	if err := AcceptAgent(t.Context(), db, "web-01", mine, HashCredential("second")); err == nil {
		t.Error("an accepted agent was approved a second time")
	}

	record, err := GetAgentIdentity(t.Context(), db, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if !CredentialMatches("first", record.CredentialHash) {
		t.Error("the credential from the first approval did not survive")
	}
}

func TestListAgentIdentitiesIsScopedAndFilterable(t *testing.T) {

	db, mine, theirs := identityDB(t)

	seed := []EnrolAgentParams{
		{AgentId: "mine-accepted", OrganisationId: mine, PublicKey: "k", Status: types.EnrolmentAccepted},
		{AgentId: "mine-pending", OrganisationId: mine, PublicKey: "k", Status: types.EnrolmentPending},
		{AgentId: "theirs", OrganisationId: theirs, PublicKey: "k", Status: types.EnrolmentAccepted},
	}
	for _, params := range seed {
		if err := EnrolAgent(t.Context(), db, params); err != nil {
			t.Fatal(err)
		}
	}

	all, err := ListAgentIdentities(t.Context(), db, mine, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 {
		t.Errorf("listed %d identities, want only this organisation's two", len(all))
	}
	for _, identity := range all {
		if identity.AgentId == "theirs" {
			t.Error("another organisation's identity was listed")
		}
	}

	pending, err := ListAgentIdentities(t.Context(), db, mine, types.EnrolmentPending)
	if err != nil {
		t.Fatal(err)
	}
	if len(pending) != 1 || pending[0].AgentId != "mine-pending" {
		t.Errorf("pending = %+v, want only the pending one", pending)
	}
}

// Revoking is how one host is cut off without touching any other agent's
// credential; it is scoped, and it genuinely removes the row so the id can be
// enrolled again by a replacement machine.
//
// Revoking something already gone is an error rather than a silent success,
// so `konfig enrolments revoke` cannot report a no-op as a revocation.
func TestRevokeAgentIdentity(t *testing.T) {

	db, mine, theirs := identityDB(t)

	err := EnrolAgent(t.Context(), db, EnrolAgentParams{
		AgentId: "web-01", OrganisationId: mine,
		PublicKey: "key", CredentialHash: HashCredential("secret"), Status: types.EnrolmentAccepted,
	})
	if err != nil {
		t.Fatal(err)
	}

	if err := RevokeAgentIdentity(t.Context(), db, "web-01", theirs); err == nil {
		t.Error("a foreign organisation revoked an identity")
	}
	if err := RevokeAgentIdentity(t.Context(), db, "web-01", mine); err != nil {
		t.Fatal(err)
	}
	if _, err := GetAgentIdentity(t.Context(), db, "web-01"); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("the identity survived a revoke: %v", err)
	}
	if err := RevokeAgentIdentity(t.Context(), db, "web-01", mine); err == nil {
		t.Error("revoking an absent identity reported success")
	}
}

// Deleting an organisation takes its identities with it: an orphaned credential
// that still authorises would outlive the tenant it belonged to.
func TestIdentitiesCascadeWithTheirOrganisation(t *testing.T) {

	db, mine, _ := identityDB(t)

	err := EnrolAgent(t.Context(), db, EnrolAgentParams{
		AgentId: "web-01", OrganisationId: mine,
		PublicKey: "key", CredentialHash: HashCredential("secret"), Status: types.EnrolmentAccepted,
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := db.Exec(`DELETE FROM organisations WHERE id = $1`, mine); err != nil {
		t.Fatal(err)
	}
	if _, err := GetAgentIdentity(t.Context(), db, "web-01"); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("an identity outlived its organisation: %v", err)
	}
}

// An enrolled agent must be able to fetch its own organisation's files.
//
// The artifact path authenticated against the organisation's shared enrolment
// token alone, while an agent that has enrolled presents a credential of its
// own - so every converge that sourced a file from the store failed, for exactly
// the agents that had done the right thing, and said "unauthorized" about a file
// the agent was entitled to.
func TestAnEnrolledAgentsCredentialResolvesItsOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_agent_credential_test")

	newAgent(t, db, "web-01", mine)

	const credential = "a-per-agent-credential"
	if err := EnrolAgent(t.Context(), db, EnrolAgentParams{
		AgentId:        "web-01",
		OrganisationId: mine,
		PublicKey:      "a-public-key",
	}); err != nil {
		t.Fatal(err)
	}
	if err := AcceptAgentIdentity(t.Context(), db, "web-01", mine, HashCredential(credential)); err != nil {
		t.Fatal(err)
	}

	got, err := OrganisationByAgentCredential(t.Context(), db, credential)
	if err != nil {
		t.Fatal(err)
	}
	if got != mine {
		t.Errorf("credential resolved to %s, want %s", got, mine)
	}
	if got == theirs {
		t.Error("a credential resolved to the wrong organisation")
	}

	// An unknown credential is not an error and not an organisation: the caller
	// falls through to the shared token, and a mistake here would hand a stranger
	// the zero uuid as if it were a tenant.
	unknown, err := OrganisationByAgentCredential(t.Context(), db, "not-a-credential")
	if err != nil {
		t.Fatalf("an unknown credential errored rather than resolving to nothing: %v", err)
	}
	if unknown != uuid.Nil {
		t.Errorf("an unknown credential resolved to %s", unknown)
	}

	empty, err := OrganisationByAgentCredential(t.Context(), db, "")
	if err != nil || empty != uuid.Nil {
		t.Errorf("an empty credential resolved to %s (%v)", empty, err)
	}
}
