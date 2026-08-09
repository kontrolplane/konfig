package handlers

import (
	"database/sql"
	"log"
	"net/http"

	"github.com/kontrolplane/konfig/pkg/queries"
)

// ListSSHHosts lists the caller's organisation SSH inventory. Read-only: SSH
// hosts are declared in the git source's konfig.hcl and reconciled on sync.
func ListSSHHosts(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		hosts, err := queries.ListSSHHosts(db, user.OrganisationId)
		if err != nil {
			log.Printf("fetching ssh hosts unsuccessful: %v", err)
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, hosts)
	}
}
