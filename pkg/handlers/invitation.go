package handlers

import (
	"database/sql"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"
)

const invitationTTL = 7 * 24 * time.Hour

// CreateInvitation invites an email address into the caller's organisation,
// optionally attached to a team. Manager-only.
func CreateInvitation(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		var body struct {
			Email  string  `json:"email"`
			Role   string  `json:"role"`
			TeamId *string `json:"team_id"`
		}
		err := json.NewDecoder(r.Body).Decode(&body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if body.Email == "" {
			http.Error(w, "email is required", http.StatusBadRequest)
			return
		}
		if body.Role == "" {
			body.Role = types.RoleMember
		}
		if body.Role != types.RoleOwner && body.Role != types.RoleAdmin && body.Role != types.RoleMember {
			http.Error(w, "invalid role", http.StatusBadRequest)
			return
		}
		if body.Role == types.RoleOwner && actor.Role != types.RoleOwner {
			http.Error(w, "only an owner can invite an owner", http.StatusForbidden)
			return
		}

		var teamId *uuid.UUID
		if body.TeamId != nil && *body.TeamId != "" {
			parsedTeamId, err := uuid.Parse(*body.TeamId)
			if err != nil {
				http.Error(w, "invalid team id", http.StatusBadRequest)
				return
			}
			inOrg, err := queries.TeamInOrg(r.Context(), db, parsedTeamId, actor.OrganisationId)
			if err != nil || !inOrg {
				http.Error(w, "invalid team", http.StatusBadRequest)
				return
			}
			teamId = &parsedTeamId
		}

		token, err := randomState()
		if err != nil {
			slog.Error("generating invitation token failed", slog.Any("error", err))
			http.Error(w, "Something went wrong on our end. Please try again.", http.StatusInternalServerError)
			return
		}

		params := queries.CreateInvitationParams{
			OrganisationId:  actor.OrganisationId,
			Email:           body.Email,
			Role:            body.Role,
			TeamId:          teamId,
			Token:           token,
			InvitedByUserId: actor.Id,
			ExpiresAt:       time.Now().Add(invitationTTL),
		}
		invitation, err := queries.CreateInvitation(r.Context(), db, params)
		if err != nil {
			slog.Error("creating invitation failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusCreated, invitation)
	}
}

// ListInvitations lists the organisation's pending invitations, paginated.
// Manager-only.
func ListInvitations(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		page := ParsePagination(r, 20, 100)
		search := SearchQuery(r)

		invitations, total, err := queries.ListInvitations(r.Context(), db, actor.OrganisationId, search, page.Limit, page.Offset())
		if err != nil {
			slog.Error("fetching invitations unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		response := Paged(invitations, total, page)
		JSON(w, http.StatusOK, response)
	}
}

// RevokeInvitation cancels a pending invitation. Manager-only.
func RevokeInvitation(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		vars := mux.Vars(r)
		invitationId, err := uuid.Parse(vars["invitation_id"])
		if err != nil {
			http.Error(w, "invalid invitation id", http.StatusBadRequest)
			return
		}

		err = queries.RevokeInvitation(r.Context(), db, invitationId, actor.OrganisationId)
		if err != nil {
			slog.Error("revoking invitation failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// GetInvitation previews an invite by token (public) so the accept page can show
// which org/role they're joining.
func GetInvitation(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		vars := mux.Vars(r)

		invitation, err := queries.GetInvitationByToken(r.Context(), db, vars["token"])
		if err != nil {
			http.Error(w, "invitation not found", http.StatusNotFound)
			return
		}

		JSON(w, http.StatusOK, invitation)
	}
}

// AcceptInvitation joins the authenticated user to the inviting organisation
// and re-mints their session cookie so the change takes effect immediately.
//
// The user's org (and role) changed; re-mint the cookie so it reflects
// immediately.
func AcceptInvitation(cfg variables.ServerServiceConfiguration, db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		userId := middlewares.GetUserIdentifier(r.Context())

		vars := mux.Vars(r)
		invitation, err := queries.AcceptInvitation(r.Context(), db, vars["token"], userId)
		if err != nil {
			slog.Error("accepting invitation failed", slog.Any("error", err))
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		user, err := queries.GetUser(r.Context(), db, userId)
		if err == nil {
			token, tokenErr := issueToken(cfg, user.Id.String(), user.OrganisationId.String(), user.Email, user.FirstName, user.LastName, user.Role)
			if tokenErr == nil {
				http.SetCookie(w, &http.Cookie{
					Name:     "Authorization",
					Value:    token,
					Path:     "/",
					Expires:  time.Now().Add(time.Hour * time.Duration(cfg.JwtTokenExpiry)),
					HttpOnly: false,
				})
			}
		}

		JSON(w, http.StatusOK, invitation)
	}
}
