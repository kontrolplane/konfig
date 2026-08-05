package handlers

import (
	"database/sql"
	"log"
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

		modules, err := queries.ListModules(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching modules unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, modules)
	}
}
