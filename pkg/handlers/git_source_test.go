package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Pointing an organisation at a repo is the single most consequential write in
// the package: from the next poll onwards the repo owns profiles, values,
// modules and the file store, and whatever the console had is reconciled away.
// So the body is checked before anything is stored - an empty repo would leave
// the organisation with a git source that syncs nothing and a file store that is
// nonetheless refused as git-managed.
func TestPutGitSourceRequiresARepo(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_put_git_source_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	cases := []struct {
		name string
		body string
	}{
		{"malformed json", `{"repo":`},
		{"empty body", ``},
		{"missing repo", `{"branch":"main"}`},
		{"empty repo", `{"repo":"","branch":"main"}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			recorder := httptest.NewRecorder()
			PutGitSource(db)(recorder, jsonRequestAs(ownerId, http.MethodPut, "/git-source", tc.body))

			if recorder.Code != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", recorder.Code)
			}
		})
	}

	if _, err := queries.GetGitSource(t.Context(), db, organisationId); err == nil {
		t.Error("a refused request still configured a git source")
	}
}

// The lifecycle the console drives: nothing configured is a 404 rather than an
// empty object, because the settings page branches on it to offer the connect
// form. Configuring it, reading it back, and removing it have to agree, since a
// stale read here decides whether the file store accepts writes.
func TestGitSourceLifecycle(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_git_source_lifecycle_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	t.Run("nothing configured", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		GetGitSource(db)(recorder, requestAs(ownerId, http.MethodGet, "/git-source", nil))

		if recorder.Code != http.StatusNotFound {
			t.Errorf("status = %d, want 404", recorder.Code)
		}
	})

	t.Run("delete before configure", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		DeleteGitSource(db)(recorder, jsonRequestAs(ownerId, http.MethodDelete, "/git-source", ""))

		if recorder.Code != http.StatusNotFound {
			t.Errorf("status = %d, want 404 when there is nothing to remove", recorder.Code)
		}
	})

	t.Run("configure", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		PutGitSource(db)(recorder, jsonRequestAs(ownerId, http.MethodPut, "/git-source", `{"repo":"https://github.com/acme/config.git","branch":"production"}`))

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
		}
	})

	t.Run("read back", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		GetGitSource(db)(recorder, requestAs(ownerId, http.MethodGet, "/git-source", nil))

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
		}

		var source types.GitSource
		decodeJSON(t, recorder, &source)
		if source.Repo != "https://github.com/acme/config.git" {
			t.Errorf("repo = %q", source.Repo)
		}
		if source.Branch != "production" {
			t.Errorf("branch = %q, want the configured branch rather than a default", source.Branch)
		}
	})

	t.Run("reconfigure replaces rather than duplicates", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		PutGitSource(db)(recorder, jsonRequestAs(ownerId, http.MethodPut, "/git-source", `{"repo":"https://github.com/acme/other.git","branch":"main"}`))
		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %q", recorder.Code, recorder.Body.String())
		}

		var sources int
		if err := db.QueryRow(`SELECT COUNT(*) FROM git_sources WHERE organisation_id = $1`, organisationId).Scan(&sources); err != nil {
			t.Fatal(err)
		}
		if sources != 1 {
			t.Errorf("the organisation has %d git sources; the sync would not know which repo owns it", sources)
		}

		source, err := queries.GetGitSource(t.Context(), db, organisationId)
		if err != nil {
			t.Fatal(err)
		}
		if source.Repo != "https://github.com/acme/other.git" {
			t.Errorf("repo = %q, want the reconfigured one", source.Repo)
		}
	})

	t.Run("remove", func(t *testing.T) {

		recorder := httptest.NewRecorder()
		DeleteGitSource(db)(recorder, jsonRequestAs(ownerId, http.MethodDelete, "/git-source", ""))

		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
		}
		if _, err := queries.GetGitSource(t.Context(), db, organisationId); err == nil {
			t.Error("the git source survived its removal")
		}
	})
}

// The git source decides whether the file store accepts writes, so the two have
// to be read as one: configuring a repo has to close the store's PUT and DELETE
// in the same organisation and leave every other organisation's open. A shared
// or mis-scoped read here would either refuse writes to an organisation with no
// repo - the only way artifacts get in on a fresh deployment - or accept writes
// the next sync silently reverts.
func TestGitSourceGatesTheFileStorePerOrganisation(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_git_source_gate_test")

	acme := newOrganisation(t, db, "acme")
	acmeOwner := newUser(t, db, acme, "owner@acme.example", types.RoleOwner)
	globex := newOrganisation(t, db, "globex")
	globexOwner := newUser(t, db, globex, "owner@globex.example", types.RoleOwner)

	upload := func(userId uuid.UUID) *httptest.ResponseRecorder {
		t.Helper()

		request := withVars(jsonRequestAs(userId, http.MethodPut, "/files/app.conf", "contents"), map[string]string{"name": "app.conf"})
		recorder := httptest.NewRecorder()

		UploadFile(db)(recorder, request)

		return recorder
	}

	if recorder := upload(acmeOwner); recorder.Code != http.StatusOK {
		t.Fatalf("an organisation with no git source could not upload: %d %q", recorder.Code, recorder.Body.String())
	}

	if err := queries.PutGitSource(t.Context(), db, acme, "https://github.com/acme/config.git", "main"); err != nil {
		t.Fatal(err)
	}

	refused := upload(acmeOwner)
	if refused.Code != http.StatusConflict {
		t.Errorf("status = %d, want 409 once a repo owns the file store", refused.Code)
	}

	// The neighbouring organisation has no repo, so its store stays open. This is
	// the assertion that the gate reads the caller's own git source.
	if recorder := upload(globexOwner); recorder.Code != http.StatusOK {
		t.Errorf("another organisation's git source closed this one's file store: %d", recorder.Code)
	}
}
