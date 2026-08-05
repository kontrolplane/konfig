package handlers

import (
	"database/sql"
	"log"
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

		values, err := queries.ListValues(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching values unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, values)
	}
}
