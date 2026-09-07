package handlers

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/gorilla/mux"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/internal/testdb"
	"github.com/kontrolplane/konfig/pkg/middlewares"
)

// handlerTestDB gives a test its own migrated schema on the shared test
// database. testdb.Open supplies the skip and the connection, but the handler
// tests here assert on whole-organisation reads - "the other tenant sees no
// rows", "the list is empty" - and those answers are only meaningful when no
// other test's fixtures are visible in the same tables. The connection is pinned
// to one so the search_path set below holds for every later query.
func handlerTestDB(t *testing.T, schema string) *sql.DB {
	t.Helper()

	db := testdb.Open(t)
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

// newOrganisation creates an organisation and returns it, so a test can put a
// row in one tenant and ask for it as another.
func newOrganisation(t *testing.T, db *sql.DB, name string) uuid.UUID {
	t.Helper()

	var organisationId uuid.UUID
	err := db.QueryRow(`INSERT INTO organisations (name) VALUES ($1) RETURNING id`, name).Scan(&organisationId)
	if err != nil {
		t.Fatalf("creating organisation %s: %v", name, err)
	}

	return organisationId
}

// newUser adds a member of the given role to an organisation. The role is
// explicit because the role gate is what most of these tests are about, and the
// column defaults to owner.
func newUser(t *testing.T, db *sql.DB, organisationId uuid.UUID, email, role string) uuid.UUID {
	t.Helper()

	var userId uuid.UUID
	err := db.QueryRow(
		`INSERT INTO users (organisation_id, email, role, provider, provider_user_id)
		 VALUES ($1, $2, $3, 'test', $2) RETURNING id`,
		organisationId, email, role,
	).Scan(&userId)
	if err != nil {
		t.Fatalf("creating user %s: %v", email, err)
	}

	return userId
}

// requestAs builds a request carrying the context the authentication middleware
// would have populated, which is the only thing the handlers read to decide who
// is calling. Passing uuid.Nil models an unauthenticated caller: it is exactly
// what GetUserIdentifier returns when the claim is missing or malformed.
func requestAs(userId uuid.UUID, method, target string, body io.Reader) *http.Request {

	request := httptest.NewRequest(method, target, body)
	ctx := context.WithValue(request.Context(), middlewares.UserClaim, userId.String())

	return request.WithContext(ctx)
}

// jsonRequestAs is requestAs with a JSON body, the shape every write handler in
// the package decodes.
func jsonRequestAs(userId uuid.UUID, method, target, body string) *http.Request {

	request := requestAs(userId, method, target, bytes.NewBufferString(body))
	request.Header.Set("Content-Type", "application/json")

	return request
}

// withVars attaches the path variables gorilla/mux would have parsed. Handlers
// read ids out of mux.Vars, so a request built by hand has none and every id
// arrives as the empty string unless it is set here.
func withVars(r *http.Request, vars map[string]string) *http.Request {
	return mux.SetURLVars(r, vars)
}

// decodeJSON decodes a recorded response body, failing the test when the handler
// answered with something that is not JSON - which is how an unexpected
// http.Error shows up.
func decodeJSON(t *testing.T, recorder *httptest.ResponseRecorder, target any) {
	t.Helper()

	if err := json.Unmarshal(recorder.Body.Bytes(), target); err != nil {
		t.Fatalf("response is not json (%d): %q", recorder.Code, recorder.Body.String())
	}
}
