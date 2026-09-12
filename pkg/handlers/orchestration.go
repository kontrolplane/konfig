package handlers

import (
	"database/sql"
	"log/slog"
	"net/http"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/queries"
)

// ListOrchestrations lists the caller's organisation orchestrations.
func ListOrchestrations(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		orchestrations, err := queries.ListOrchestrations(r.Context(), db, user.OrganisationId)
		if err != nil {
			slog.Error("fetching orchestrations unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, orchestrations)
	}
}

// GetOrchestration returns a single orchestration in the caller's organisation.
func GetOrchestration(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		id, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid orchestration id", http.StatusBadRequest)
			return
		}

		orchestration, err := queries.GetOrchestration(r.Context(), db, id, user.OrganisationId)
		if err != nil {
			http.Error(w, "orchestration not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, orchestration)
	}
}
