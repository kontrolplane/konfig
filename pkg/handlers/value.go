package handlers

import (
	"database/sql"
	"log/slog"
	"net/http"

	"github.com/kontrolplane/konfig/pkg/queries"
)

// ListValues lists the caller's organisation values.
func ListValues(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		values, err := queries.ListValues(r.Context(), db, user.OrganisationId)
		if err != nil {
			slog.Error("fetching values unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, values)
	}
}
