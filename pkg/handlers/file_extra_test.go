package handlers

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The store is the only way an artifact reaches an agent on a deployment with no
// git source, so the round trip is the contract: what was uploaded is what comes
// back, byte for byte, under the name it was given. The hash is not decorative -
// the agent compares it to decide whether to re-fetch, so a hash computed over
// anything but the stored bytes turns every poll into a download.
func TestUploadThenGetFileRoundTrips(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_file_roundtrip_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	content := "server {\n\tlisten 80;\n}\n"
	sum := sha256.Sum256([]byte(content))
	wantHash := hex.EncodeToString(sum[:])

	upload := httptest.NewRecorder()
	UploadFile(db)(upload, withVars(jsonRequestAs(ownerId, http.MethodPut, "/files/nginx.conf", content), map[string]string{"name": "nginx.conf"}))

	if upload.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", upload.Code, upload.Body.String())
	}

	var metadata struct {
		Name string `json:"name"`
		Hash string `json:"hash"`
		Size int    `json:"size"`
	}
	decodeJSON(t, upload, &metadata)
	if metadata.Name != "nginx.conf" {
		t.Errorf("name = %q", metadata.Name)
	}
	if metadata.Hash != wantHash {
		t.Errorf("hash = %q, want the sha256 of the content", metadata.Hash)
	}
	if metadata.Size != len(content) {
		t.Errorf("size = %d, want %d", metadata.Size, len(content))
	}

	get := httptest.NewRecorder()
	GetFile(db)(get, withVars(requestAs(ownerId, http.MethodGet, "/files/nginx.conf", nil), map[string]string{"name": "nginx.conf"}))

	if get.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", get.Code)
	}
	if got := get.Body.String(); got != content {
		t.Errorf("content = %q, want %q", got, content)
	}
	// Raw bytes, not JSON: the agent writes the body to disk unchanged, so a
	// content type that invited a client to re-encode it would corrupt binaries.
	if contentType := get.Header().Get("Content-Type"); contentType != "application/octet-stream" {
		t.Errorf("Content-Type = %q, want application/octet-stream", contentType)
	}
	if etag := get.Header().Get("Etag"); etag != `"`+wantHash+`"` {
		t.Errorf("Etag = %q, want the quoted content hash", etag)
	}
}

// Uploading the same name twice replaces rather than accumulates: the store is
// keyed by name within the organisation, and that is what makes a re-upload the
// way an artifact is edited. A second row would leave the agent's fetch
// ambiguous, and the earlier content reachable.
func TestUploadFileReplacesByName(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_file_replace_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	for _, content := range []string{"first", "second"} {
		recorder := httptest.NewRecorder()
		UploadFile(db)(recorder, withVars(jsonRequestAs(ownerId, http.MethodPut, "/files/app.conf", content), map[string]string{"name": "app.conf"}))
		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %q", recorder.Code, recorder.Body.String())
		}
	}

	var rows int
	if err := db.QueryRow(`SELECT COUNT(*) FROM files WHERE organisation_id = $1 AND name = 'app.conf'`, organisationId).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 1 {
		t.Errorf("%d rows for one artifact name", rows)
	}

	artifact, err := queries.GetFileByName(t.Context(), db, organisationId, "app.conf")
	if err != nil {
		t.Fatal(err)
	}
	if string(artifact.Content) != "second" {
		t.Errorf("content = %q, want the re-upload", artifact.Content)
	}
}

// The size cap is a memory limit rather than a policy: the body is read into a
// byte slice and then into a database column, so an unbounded upload is an
// unbounded allocation on the controlplane. The limit reader takes one byte past
// the cap precisely so the handler can tell "exactly at the cap" from "over it",
// and that boundary is where an off-by-one would let the cap be exceeded.
func TestUploadFileRefusesOversizeContent(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_file_size_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	t.Run("exactly at the cap", func(t *testing.T) {

		request := withVars(requestAs(ownerId, http.MethodPut, "/files/big.bin", bytes.NewReader(bytes.Repeat([]byte("a"), maxFileSize))), map[string]string{"name": "big.bin"})
		recorder := httptest.NewRecorder()

		UploadFile(db)(recorder, request)

		if recorder.Code != http.StatusOK {
			t.Errorf("status = %d, want an artifact of exactly the cap to be accepted", recorder.Code)
		}
	})

	t.Run("one byte over", func(t *testing.T) {

		request := withVars(requestAs(ownerId, http.MethodPut, "/files/toobig.bin", bytes.NewReader(bytes.Repeat([]byte("a"), maxFileSize+1))), map[string]string{"name": "toobig.bin"})
		recorder := httptest.NewRecorder()

		UploadFile(db)(recorder, request)

		if recorder.Code != http.StatusRequestEntityTooLarge {
			t.Errorf("status = %d, want 413", recorder.Code)
		}
		if _, err := queries.GetFileByName(t.Context(), db, organisationId, "toobig.bin"); err == nil {
			t.Error("the oversize artifact was stored anyway")
		}
	})
}

// An empty body is a legitimate artifact - a placeholder file, a cleared config -
// and must not be mistaken for a missing one. It also exercises the hash of
// nothing, which is a real value rather than the empty string.
func TestUploadFileAcceptsEmptyContent(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_file_empty_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	recorder := httptest.NewRecorder()
	UploadFile(db)(recorder, withVars(jsonRequestAs(ownerId, http.MethodPut, "/files/empty.conf", ""), map[string]string{"name": "empty.conf"}))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", recorder.Code, recorder.Body.String())
	}

	artifact, err := queries.GetFileByName(t.Context(), db, organisationId, "empty.conf")
	if err != nil {
		t.Fatalf("an empty artifact was not stored: %v", err)
	}
	if len(artifact.Content) != 0 {
		t.Errorf("content = %q, want empty", artifact.Content)
	}

	sum := sha256.Sum256(nil)
	if artifact.Hash != hex.EncodeToString(sum[:]) {
		t.Errorf("hash = %q, want the sha256 of the empty string", artifact.Hash)
	}
}

// A name that names nothing is a 404 on both the read and the delete. The delete
// matters more: without the check it would answer success for an artifact that
// was never there, and the console would report a deletion that never happened.
func TestFileHandlersReportAnUnknownName(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_file_unknown_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	for _, name := range []string{"missing.conf", ""} {
		t.Run("get "+name, func(t *testing.T) {

			recorder := httptest.NewRecorder()
			GetFile(db)(recorder, withVars(requestAs(ownerId, http.MethodGet, "/files/x", nil), map[string]string{"name": name}))

			if recorder.Code != http.StatusNotFound {
				t.Errorf("status = %d, want 404", recorder.Code)
			}
		})

		t.Run("delete "+name, func(t *testing.T) {

			recorder := httptest.NewRecorder()
			DeleteFile(db)(recorder, withVars(jsonRequestAs(ownerId, http.MethodDelete, "/files/x", ""), map[string]string{"name": name}))

			if recorder.Code != http.StatusNotFound {
				t.Errorf("status = %d, want 404", recorder.Code)
			}
		})
	}
}

// The delete that works, asserted on the store rather than the envelope, plus
// the second delete of the same name: a repeated DELETE has to become a 404
// rather than reporting success for an artifact that is already gone.
func TestDeleteFileRemovesTheArtifactOnce(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_file_delete_test")

	organisationId := newOrganisation(t, db, "acme")
	ownerId := newUser(t, db, organisationId, "owner@acme.example", types.RoleOwner)

	if _, err := queries.PutFile(t.Context(), db, queries.PutFileParams{OrganisationId: organisationId, Name: "app.conf", Hash: "hash", Size: 1, Content: []byte("x")}); err != nil {
		t.Fatal(err)
	}

	first := httptest.NewRecorder()
	DeleteFile(db)(first, withVars(jsonRequestAs(ownerId, http.MethodDelete, "/files/app.conf", ""), map[string]string{"name": "app.conf"}))
	if first.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %q", first.Code, first.Body.String())
	}
	if _, err := queries.GetFileByName(t.Context(), db, organisationId, "app.conf"); err == nil {
		t.Error("the artifact survived its deletion")
	}

	second := httptest.NewRecorder()
	DeleteFile(db)(second, withVars(jsonRequestAs(ownerId, http.MethodDelete, "/files/app.conf", ""), map[string]string{"name": "app.conf"}))
	if second.Code != http.StatusNotFound {
		t.Errorf("the second delete returned %d, want 404", second.Code)
	}
}

// Reading the store is open to every member - agents fetch artifacts and people
// need to see what is deployed - while writing is not. The gate order matters
// too: a member hitting a git-managed store must be told they lack the role,
// not that the store is managed, which would confirm a repo they cannot see.
func TestFileStoreIsReadableByAMemberButNotWritable(t *testing.T) {

	db := handlerTestDB(t, "konfig_handlers_file_member_test")

	organisationId := newOrganisation(t, db, "acme")
	memberId := newUser(t, db, organisationId, "member@acme.example", types.RoleMember)

	if _, err := queries.PutFile(t.Context(), db, queries.PutFileParams{OrganisationId: organisationId, Name: "app.conf", Hash: "hash", Size: 1, Content: []byte("x")}); err != nil {
		t.Fatal(err)
	}
	if err := queries.PutGitSource(t.Context(), db, organisationId, "https://github.com/acme/config.git", "main"); err != nil {
		t.Fatal(err)
	}

	list := httptest.NewRecorder()
	ListFiles(db)(list, requestAs(memberId, http.MethodGet, "/files", nil))
	if list.Code != http.StatusOK {
		t.Errorf("a member listing artifacts got %d, want 200", list.Code)
	}

	read := httptest.NewRecorder()
	GetFile(db)(read, withVars(requestAs(memberId, http.MethodGet, "/files/app.conf", nil), map[string]string{"name": "app.conf"}))
	if read.Code != http.StatusOK {
		t.Errorf("a member reading an artifact got %d, want 200", read.Code)
	}

	write := httptest.NewRecorder()
	UploadFile(db)(write, withVars(jsonRequestAs(memberId, http.MethodPut, "/files/app.conf", "new"), map[string]string{"name": "app.conf"}))
	if write.Code != http.StatusForbidden {
		t.Errorf("a member uploading got %d, want 403 before the git-managed refusal", write.Code)
	}
	if strings.Contains(write.Body.String(), "github.com") {
		t.Error("the refusal named the organisation's repo to a caller who cannot read the git source")
	}
}
