package handlers

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/queries"
)

// openFileTestDB opens the throwaway database named by KONFIG_TEST_DATABASE_URL,
// with migrations applied. Skipped when unset, as everywhere else.
func openFileTestDB(t *testing.T) *sql.DB {
	t.Helper()

	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the file store gate test")
	}
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := storage.Migrate(db); err != nil {
		t.Fatalf("applying migrations: %v", err)
	}
	return db
}

// The file store's PUT and DELETE stayed open after profiles, values and modules
// had theirs removed, so the store and the sync disagreed in public: a delete
// succeeded and the next sync restored the artifact. The gate is what closes
// that, and it has to be conditional - an organisation with no git source still
// needs the routes, since the store is then the only way an artifact gets in.
func TestFileStoreGateFollowsTheGitSource(t *testing.T) {

	db := openFileTestDB(t)

	var organisationId uuid.UUID
	err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('file-gate-test') RETURNING id`).Scan(&organisationId)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM git_sources WHERE organisation_id = $1`, organisationId)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, organisationId)
	})

	// No git source: the store is the only way in, so writes stay open.
	recorder := httptest.NewRecorder()
	if gitManaged(db, recorder, organisationId) {
		t.Error("writes were refused for an organisation with no git source")
	}

	if err := queries.PutGitSource(db, organisationId, "https://github.com/acme/config.git", "main"); err != nil {
		t.Fatal(err)
	}

	// With one, the repo owns files/ and the write is refused.
	recorder = httptest.NewRecorder()
	if !gitManaged(db, recorder, organisationId) {
		t.Fatal("a write was allowed while a git source owns the file store")
	}
	if recorder.Code != http.StatusConflict {
		t.Errorf("status = %d, want 409", recorder.Code)
	}
	// The refusal names where the change belongs, rather than only refusing it.
	if body := recorder.Body.String(); !strings.Contains(body, "acme/config.git") {
		t.Errorf("refusal does not name the repo to commit to: %q", body)
	}
}
