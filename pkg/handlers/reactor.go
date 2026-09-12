package handlers

import (
	"database/sql"
	"log/slog"
	"net/http"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/queries"
)

// ListReactors lists the caller's organisation reactors.
func ListReactors(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		reactors, err := queries.ListReactors(r.Context(), db, user.OrganisationId)
		if err != nil {
			slog.Error("fetching reactors unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, reactors)
	}
}

// GetReactor returns a single reactor in the caller's organisation.
func GetReactor(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		reactorId, err := uuid.Parse(mux.Vars(r)["id"])
		if err != nil {
			http.Error(w, "invalid reactor id", http.StatusBadRequest)
			return
		}

		reactor, err := queries.GetReactor(r.Context(), db, reactorId, user.OrganisationId)
		if err != nil {
			http.Error(w, "reactor not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, reactor)
	}
}
