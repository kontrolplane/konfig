package handlers

import (
	"database/sql"
	"log/slog"
	"net/http"

	"github.com/kontrolplane/konfig/pkg/queries"
)

// ListModules lists the caller's organisation modules.
func ListModules(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		modules, err := queries.ListModules(r.Context(), db, user.OrganisationId)
		if err != nil {
			slog.Error("fetching modules unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, modules)
	}
}
