package handlers

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"io"
	"log/slog"
	"net/http"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/queries"
)

// maxFileSize caps an uploaded artifact. note: content is held in memory
// and a DB column; 10 MB is plenty for config artifacts, raise if that changes.
const maxFileSize = 10 << 20

// gitManaged reports whether the organisation's file store is owned by a git
// source, writing the refusal when it is.
//
// The store predates the manifest, so its PUT and DELETE stayed open after
// profiles, values and modules had theirs removed - and once a repo carries
// `files/`, the sync prunes every artifact the repo does not declare. The two
// disagreed in public: a delete succeeded, the console reported it, and the next
// sync put the artifact back within the poll interval; an upload of a name the
// repo does not carry survived exactly as long and then vanished with no trace.
// Refusing here is the honest description of what the code does, and it matches
// how the other three read-only surfaces already behave.
//
// An organisation with no git source keeps both routes: the store is then the
// only way artifacts get in, which is how a deployment starts.
//
// 409 rather than 403: the caller has the right to do this, and would on an
// organisation without a git source. What refuses it is the state of this
// one, which is what a conflict means.
func gitManaged(ctx context.Context, db *sql.DB, w http.ResponseWriter, organisationId uuid.UUID) bool {

	source, err := queries.GetGitSource(ctx, db, organisationId)
	if err != nil || source.Repo == "" {
		return false
	}

	http.Error(w, "the file store is managed by its git source: commit to "+source.Repo+" instead", http.StatusConflict)
	return true
}

// ListFiles lists the caller's organisation artifacts (metadata only).
func ListFiles(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		files, err := queries.ListFiles(r.Context(), db, user.OrganisationId)
		if err != nil {
			slog.Error("fetching files unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, files)
	}
}

// GetFile returns an artifact's raw content.
func GetFile(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		artifact, err := queries.GetFileByName(r.Context(), db, user.OrganisationId, mux.Vars(r)["name"])
		if err != nil {
			http.Error(w, "file not found", http.StatusNotFound)
			return
		}

		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Etag", `"`+artifact.Hash+`"`)
		w.Write(artifact.Content)
	}
}

// UploadFile stores (or replaces) an artifact by name. The request body is the
// raw content. Manager-only.
func UploadFile(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		if gitManaged(r.Context(), db, w, actor.OrganisationId) {
			return
		}

		name := mux.Vars(r)["name"]

		content, err := io.ReadAll(io.LimitReader(r.Body, maxFileSize+1))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if len(content) > maxFileSize {
			http.Error(w, "file too large", http.StatusRequestEntityTooLarge)
			return
		}

		sum := sha256.Sum256(content)
		hash := hex.EncodeToString(sum[:])

		id, err := queries.PutFile(r.Context(), db, queries.PutFileParams{
			OrganisationId: actor.OrganisationId,
			Name:           name,
			Hash:           hash,
			Size:           int64(len(content)),
			Content:        content,
		})
		if err != nil {
			slog.Error("file upload failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]any{"id": id, "name": name, "hash": hash, "size": len(content)})
	}
}

// DeleteFile removes an artifact from the caller's organisation. Manager-only.
func DeleteFile(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		if gitManaged(r.Context(), db, w, actor.OrganisationId) {
			return
		}

		err := queries.DeleteFile(r.Context(), db, actor.OrganisationId, mux.Vars(r)["name"])
		if err != nil {
			http.Error(w, "file not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}
