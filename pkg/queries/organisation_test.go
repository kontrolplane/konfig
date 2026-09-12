package queries

import (
	"database/sql"
	"os"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/kontrolplane/konfig/internal/storage"
)

// testDB brings up a throwaway schema on KONFIG_TEST_DATABASE_URL, migrated to
// the current version, so query tests run against the real schema without
// touching anything else sharing the database. Skipped when unset.
//
// Pin to one connection so SET search_path holds for every later query.
func testDB(t *testing.T, schema string) *sql.DB {
	t.Helper()

	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the query tests")
	}

	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)

	if _, err := db.Exec(`DROP SCHEMA IF EXISTS ` + schema + ` CASCADE`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE SCHEMA ` + schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Exec(`DROP SCHEMA IF EXISTS ` + schema + ` CASCADE`) })
	if _, err := db.Exec(`SET search_path TO ` + schema); err != nil {
		t.Fatal(err)
	}
	if err := storage.Migrate(db); err != nil {
		t.Fatalf("migrating test schema: %v", err)
	}

	return db
}

func agentToken(t *testing.T, db *sql.DB, organisation string) string {
	t.Helper()
	var token string
	if err := db.QueryRow(`SELECT COALESCE(agent_token, '') FROM organisations WHERE name = $1`, organisation).Scan(&token); err != nil {
		t.Fatalf("reading agent token for %s: %v", organisation, err)
	}
	return token
}

// A new organisation is always enrollable: it gets its own token without an
// operator generating one, and a configured AGENT_ENROLMENT_TOKEN goes to the
// first organisation that asks, so the agents in a compose stack, carrying that
// same value, land in the organisation created on first login.
//
// The token identifies exactly one organisation, so the next one gets its
// own. Logging in again is a lookup, not a re-provision: the token stays
// put.
func TestFindOrCreateOAuthUserIssuesAgentTokens(t *testing.T) {

	db := testDB(t, "konfig_queries_token_test")

	if _, _, err := FindOrCreateOAuthUser(t.Context(), db, "github", "1", "first@example.com", "first", "", "configured-token"); err != nil {
		t.Fatal(err)
	}
	if got := agentToken(t, db, "first"); got != "configured-token" {
		t.Errorf("first organisation should claim the configured token, got %q", got)
	}

	if _, _, err := FindOrCreateOAuthUser(t.Context(), db, "github", "2", "second@example.com", "second", "", "configured-token"); err != nil {
		t.Fatal(err)
	}
	second := agentToken(t, db, "second")
	if second == "configured-token" {
		t.Error("a second organisation must not share the configured token")
	}
	if second == "" {
		t.Error("every organisation should be issued an agent token")
	}

	if _, _, err := FindOrCreateOAuthUser(t.Context(), db, "github", "1", "first@example.com", "first", "", "configured-token"); err != nil {
		t.Fatal(err)
	}
	if got := agentToken(t, db, "first"); got != "configured-token" {
		t.Errorf("token changed on a repeat login: %q", got)
	}
}

// ClaimAgentEnrolmentToken is what picks up a deployment that predates
// auto-issued tokens: the token-less organisation takes the configured token,
// and once some organisation holds it the claim is a no-op.
//
// Idempotent: called again on every startup and poll, it must not move the
// token or hand it to a second organisation. An unset token is never
// claimed.
func TestClaimAgentEnrolmentToken(t *testing.T) {

	db := testDB(t, "konfig_queries_claim_test")

	if _, err := db.Exec(`INSERT INTO organisations (name) VALUES ('legacy')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO organisations (name, agent_token) VALUES ('tokenised', 'other-token')`); err != nil {
		t.Fatal(err)
	}

	organisation, claimed, err := ClaimAgentEnrolmentToken(t.Context(), db, "configured-token")
	if err != nil {
		t.Fatal(err)
	}
	if !claimed || organisation != "legacy" {
		t.Fatalf("expected the token-less organisation to claim it, got %q claimed=%v", organisation, claimed)
	}
	if got := agentToken(t, db, "legacy"); got != "configured-token" {
		t.Errorf("token not stored, got %q", got)
	}
	if got := agentToken(t, db, "tokenised"); got != "other-token" {
		t.Errorf("an organisation with its own token must be left alone, got %q", got)
	}

	if _, err := db.Exec(`INSERT INTO organisations (name) VALUES ('another')`); err != nil {
		t.Fatal(err)
	}
	if _, claimed, err = ClaimAgentEnrolmentToken(t.Context(), db, "configured-token"); err != nil {
		t.Fatal(err)
	}
	if claimed {
		t.Error("the token was already held; claiming again must be a no-op")
	}
	if got := agentToken(t, db, "another"); got != "" {
		t.Errorf("a second organisation took the token: %q", got)
	}

	if _, claimed, err = ClaimAgentEnrolmentToken(t.Context(), db, ""); err != nil || claimed {
		t.Errorf("empty token: claimed=%v err=%v", claimed, err)
	}
}

// Two organisations sharing an enrolment token would make token -> organisation
// resolution ambiguous, so the schema forbids it while leaving any number of
// token-less organisations alone.
func TestAgentTokenIsUniquePerOrganisation(t *testing.T) {

	db := testDB(t, "konfig_queries_unique_test")

	if _, err := db.Exec(`INSERT INTO organisations (name, agent_token) VALUES ('one', 'shared')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO organisations (name, agent_token) VALUES ('two', 'shared')`); err == nil {
		t.Error("a duplicate agent token was accepted")
	}
	if _, err := db.Exec(`INSERT INTO organisations (name) VALUES ('no-token-one')`); err != nil {
		t.Errorf("token-less organisation rejected: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO organisations (name) VALUES ('no-token-two')`); err != nil {
		t.Errorf("second token-less organisation rejected: %v", err)
	}
}
