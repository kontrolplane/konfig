package handlers

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"io"
	"log/slog"
	"net/http"

	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/queries"
)

// maxFileSize caps an uploaded artifact. ponytail: content is held in memory
// and a DB column; 10 MB is plenty for config artifacts, raise if that changes.
const maxFileSize = 10 << 20

// ListFiles lists the caller's organisation artifacts (metadata only).
func ListFiles(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		files, err := queries.ListFiles(db, user.OrganisationId)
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

		artifact, err := queries.GetFileByName(db, user.OrganisationId, mux.Vars(r)["name"])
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

		id, err := queries.PutFile(db, queries.PutFileParams{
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

		err := queries.DeleteFile(db, actor.OrganisationId, mux.Vars(r)["name"])
		if err != nil {
			http.Error(w, "file not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}
