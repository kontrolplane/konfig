package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"

	"github.com/kontrolplane/konfig/pkg/queries"
)

// gitSourceBody is the PUT request shape for configuring a git source.
type gitSourceBody struct {
	Repo   string `json:"repo"`
	Branch string `json:"branch"`
}

// GetGitSource returns the caller's organisation git source.
func GetGitSource(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		source, err := queries.GetGitSource(r.Context(), db, user.OrganisationId)
		if err != nil {
			http.Error(w, "no git source configured", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, source)
	}
}

// PutGitSource sets the caller's organisation git source. Manager-only.
func PutGitSource(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		var body gitSourceBody
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if body.Repo == "" {
			http.Error(w, "repo is required", http.StatusBadRequest)
			return
		}

		if err := queries.PutGitSource(r.Context(), db, actor.OrganisationId, body.Repo, body.Branch); err != nil {
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// DeleteGitSource removes the caller's organisation git source. Manager-only.
func DeleteGitSource(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		if err := queries.DeleteGitSource(r.Context(), db, actor.OrganisationId); err != nil {
			http.Error(w, "no git source configured", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}
