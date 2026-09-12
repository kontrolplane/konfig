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

// ListTeams lists the caller's organisation teams, paginated.
func ListTeams(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		page := ParsePagination(r, 20, 100)
		search := SearchQuery(r)

		teams, total, err := queries.ListTeams(r.Context(), db, user.OrganisationId, search, page.Limit, page.Offset())
		if err != nil {
			slog.Error("fetching teams unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		response := Paged(teams, total, page)
		JSON(w, http.StatusOK, response)
	}
}

// CreateTeam creates a new team in the caller's organisation. Manager-only.
func CreateTeam(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		var body struct {
			Name string `json:"name"`
		}
		err := json.NewDecoder(r.Body).Decode(&body)
		if err != nil || body.Name == "" {
			http.Error(w, "name is required", http.StatusBadRequest)
			return
		}

		teamId, err := queries.CreateTeam(r.Context(), db, actor.OrganisationId, body.Name)
		if err != nil {
			slog.Error("team creation failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusCreated, map[string]interface{}{"team_id": teamId})
	}
}

// RenameTeam changes a team's name. Manager-only.
func RenameTeam(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		vars := mux.Vars(r)
		teamId, err := uuid.Parse(vars["team_id"])
		if err != nil {
			http.Error(w, "invalid team id", http.StatusBadRequest)
			return
		}

		var body struct {
			Name string `json:"name"`
		}
		err = json.NewDecoder(r.Body).Decode(&body)
		if err != nil || body.Name == "" {
			http.Error(w, "name is required", http.StatusBadRequest)
			return
		}

		err = queries.RenameTeam(r.Context(), db, teamId, actor.OrganisationId, body.Name)
		if err != nil {
			slog.Error("renaming team failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// DeleteTeam removes a team from the caller's organisation. Manager-only.
//
// Returned as 409: the common cause is a team still referenced elsewhere.
func DeleteTeam(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		vars := mux.Vars(r)
		teamId, err := uuid.Parse(vars["team_id"])
		if err != nil {
			http.Error(w, "invalid team id", http.StatusBadRequest)
			return
		}

		err = queries.DeleteTeam(r.Context(), db, teamId, actor.OrganisationId)
		if err != nil {
			slog.Error("deleting team failed", slog.Any("error", err))
			http.Error(w, "could not delete team", http.StatusConflict)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// ListTeamMembers lists a team's members, scoped to the caller's organisation.
func ListTeamMembers(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		vars := mux.Vars(r)
		teamId, err := uuid.Parse(vars["team_id"])
		if err != nil {
			http.Error(w, "invalid team id", http.StatusBadRequest)
			return
		}

		inOrg, err := queries.TeamInOrg(r.Context(), db, teamId, user.OrganisationId)
		if err != nil || !inOrg {
			http.Error(w, "team not found", http.StatusNotFound)
			return
		}

		members, err := queries.ListTeamMembers(r.Context(), db, teamId)
		if err != nil {
			slog.Error("fetching team members unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, members)
	}
}

// AddTeamMember adds an organisation member to a team. Manager-only.
func AddTeamMember(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		vars := mux.Vars(r)
		teamId, err := uuid.Parse(vars["team_id"])
		if err != nil {
			http.Error(w, "invalid team id", http.StatusBadRequest)
			return
		}

		var body struct {
			UserId string `json:"user_id"`
		}
		err = json.NewDecoder(r.Body).Decode(&body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		memberId, err := uuid.Parse(body.UserId)
		if err != nil {
			http.Error(w, "invalid user id", http.StatusBadRequest)
			return
		}

		inOrg, err := queries.TeamInOrg(r.Context(), db, teamId, actor.OrganisationId)
		if err != nil || !inOrg {
			http.Error(w, "team not found", http.StatusNotFound)
			return
		}

		target, err := queries.GetUser(r.Context(), db, memberId)
		if err != nil || target.OrganisationId != actor.OrganisationId {
			http.Error(w, "member not found", http.StatusNotFound)
			return
		}

		err = queries.AddTeamMember(r.Context(), db, teamId, memberId)
		if err != nil {
			slog.Error("adding team member failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// RemoveTeamMember removes a member from a team. Manager-only.
func RemoveTeamMember(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		vars := mux.Vars(r)
		teamId, err := uuid.Parse(vars["team_id"])
		if err != nil {
			http.Error(w, "invalid team id", http.StatusBadRequest)
			return
		}

		memberId, err := uuid.Parse(vars["user_id"])
		if err != nil {
			http.Error(w, "invalid user id", http.StatusBadRequest)
			return
		}

		inOrg, err := queries.TeamInOrg(r.Context(), db, teamId, actor.OrganisationId)
		if err != nil || !inOrg {
			http.Error(w, "team not found", http.StatusNotFound)
			return
		}

		err = queries.RemoveTeamMember(r.Context(), db, teamId, memberId)
		if err != nil {
			slog.Error("removing team member failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}
