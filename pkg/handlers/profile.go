package handlers

import (
	"database/sql"
	"log/slog"
	"net/http"

	"github.com/kontrolplane/konfig/pkg/queries"
)

// ListProfiles lists the caller's organisation profiles.
func ListProfiles(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		profiles, err := queries.ListProfiles(r.Context(), db, user.OrganisationId)
		if err != nil {
			slog.Error("fetching profiles unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, profiles)
	}
}

// GetAgentToken returns the caller organisation's agent enrolment token.
func GetAgentToken(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		token, err := queries.GetAgentToken(r.Context(), db, user.OrganisationId)
		if err != nil {
			slog.Error("fetching agent token unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"agent_token": token})
	}
}

// RegenerateAgentToken issues a fresh agent enrolment token. Manager-only.
func RegenerateAgentToken(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		token, err := queries.RegenerateAgentToken(r.Context(), db, actor.OrganisationId)
		if err != nil {
			slog.Error("regenerating agent token failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"agent_token": token})
	}
}
