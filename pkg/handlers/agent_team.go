package handlers

import (
	"database/sql"
	"encoding/json"
	"log/slog"
	"net/http"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/queries"
)

// GetAgentTeams lists the teams an agent is attached to, within the caller's
// organisation.
func GetAgentTeams(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		vars := mux.Vars(r)
		agentId := vars["id"]

		teams, err := queries.GetAgentTeams(r.Context(), db, agentId, user.OrganisationId)
		if err != nil {
			slog.Error("fetching agent teams unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, teams)
	}
}

// SetAgentTeams replaces an agent's team attachments. Manager-only; foreign
// team ids (outside the caller's organisation) are silently skipped.
func SetAgentTeams(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		vars := mux.Vars(r)
		agentId := vars["id"]

		var body struct {
			TeamIds []string `json:"team_ids"`
		}
		err := json.NewDecoder(r.Body).Decode(&body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		teamIds := make([]uuid.UUID, 0, len(body.TeamIds))
		for _, raw := range body.TeamIds {
			teamId, err := uuid.Parse(raw)
			if err != nil {
				http.Error(w, "invalid team id", http.StatusBadRequest)
				return
			}
			teamIds = append(teamIds, teamId)
		}

		err = queries.SetAgentTeams(r.Context(), db, agentId, teamIds, actor.OrganisationId)
		if err != nil {
			slog.Error("setting agent teams failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		w.WriteHeader(http.StatusNoContent)
	}
}
