package queries

import (
	"database/sql"
	"testing"

	"github.com/google/uuid"
)

// The helpers the org-scoped query tests share.
//
// Almost every read in this package takes an organisation id, and the failure
// they are all guarding against is the same one: a query that filters in Go
// rather than in SQL, or forgets the filter entirely, returns another tenant's
// rows. A test with one organisation in the schema cannot tell the difference,
// so these helpers make two the default and give every test a real second tenant
// to fail against.

// twoOrgs migrates a throwaway schema and inserts two organisations into it: the
// caller's, and a foreign one whose rows must never appear in an answer.
func twoOrgs(t *testing.T, schema string) (*sql.DB, uuid.UUID, uuid.UUID) {
	t.Helper()

	db := testDB(t, schema)
	return db, newOrg(t, db, "mine"), newOrg(t, db, "theirs")
}

// newOrg inserts an organisation and returns its id. Foreign keys point at this
// table from almost everywhere, so a test that invents a uuid instead is testing
// against a row shape the database would refuse.
func newOrg(t *testing.T, db *sql.DB, name string) uuid.UUID {
	t.Helper()

	var id uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ($1) RETURNING id`, name).Scan(&id); err != nil {
		t.Fatalf("inserting organisation %q: %v", name, err)
	}
	return id
}

// newAgent inserts an agent row. Since migration 0019 every agent-keyed table
// has a foreign key onto this one, so seeding tasks, dispatched state, orphans,
// or an inventory for an agent that was never registered is no longer something
// the database will accept.
func newAgent(t *testing.T, db *sql.DB, id string, organisationId uuid.UUID) {
	t.Helper()

	_, err := db.Exec(
		`INSERT INTO agents (id, name, status, last_seen, organisation_id) VALUES ($1, $1, 'online', now(), $2)`,
		id, organisationId,
	)
	if err != nil {
		t.Fatalf("inserting agent %q: %v", id, err)
	}
}

// newUser inserts a user in the organisation and returns its id. Emails are
// globally unique in this schema, so callers pass one that is unique per test.
func newUser(t *testing.T, db *sql.DB, organisationId uuid.UUID, email, role string) uuid.UUID {
	t.Helper()

	var id uuid.UUID
	err := db.QueryRow(
		`INSERT INTO users (organisation_id, email, role, provider, provider_user_id) VALUES ($1, $2, $3, 'github', $2) RETURNING id`,
		organisationId, email, role,
	).Scan(&id)
	if err != nil {
		t.Fatalf("inserting user %q: %v", email, err)
	}
	return id
}

// countRows answers "is it still there" without every test writing the same
// three lines of scanning.
func countRows(t *testing.T, db *sql.DB, query string, args ...any) int {
	t.Helper()

	var total int
	if err := db.QueryRow(query, args...).Scan(&total); err != nil {
		t.Fatalf("counting (%s): %v", query, err)
	}
	return total
}
