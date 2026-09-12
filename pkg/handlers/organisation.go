package handlers

import (
	"database/sql"
	"encoding/json"
	"log/slog"
	"net/http"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// GetMembers lists the caller's organisation members, paginated.
func GetMembers(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, err := currentUser(db, r)
		if err != nil {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		page := ParsePagination(r, 20, 100)
		search := SearchQuery(r)

		members, total, err := queries.GetOrganisationMembers(r.Context(), db, user.OrganisationId, search, page.Limit, page.Offset())
		if err != nil {
			slog.Error("fetching organisation members unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		response := Paged(members, total, page)
		err = JSON(w, http.StatusOK, response)
		if err != nil {
			slog.Error("json encode unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
		}
	}
}

// UpdateMemberRole changes an organisation member's role, guarding the owner
// role (owner-only grants, never demote the last owner). Manager-only.
func UpdateMemberRole(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		vars := mux.Vars(r)
		memberId, err := uuid.Parse(vars["user_id"])
		if err != nil {
			http.Error(w, "invalid user id", http.StatusBadRequest)
			return
		}

		var body struct {
			Role string `json:"role"`
		}
		err = json.NewDecoder(r.Body).Decode(&body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if body.Role != types.RoleOwner && body.Role != types.RoleAdmin && body.Role != types.RoleMember {
			http.Error(w, "invalid role", http.StatusBadRequest)
			return
		}
		if body.Role == types.RoleOwner && actor.Role != types.RoleOwner {
			http.Error(w, "only an owner can grant the owner role", http.StatusForbidden)
			return
		}

		target, err := queries.GetUser(r.Context(), db, memberId)
		if err != nil || target.OrganisationId != actor.OrganisationId {
			http.Error(w, "member not found", http.StatusNotFound)
			return
		}
		if target.Role == types.RoleOwner && actor.Role != types.RoleOwner {
			http.Error(w, "only an owner can change an owner's role", http.StatusForbidden)
			return
		}
		if target.Role == types.RoleOwner && body.Role != types.RoleOwner {
			others, _ := queries.CountOtherOwners(r.Context(), db, actor.OrganisationId, target.Id)
			if others == 0 {
				http.Error(w, "cannot demote the last owner", http.StatusBadRequest)
				return
			}
		}

		err = queries.UpdateMemberRole(r.Context(), db, memberId, actor.OrganisationId, body.Role)
		if err != nil {
			slog.Error("updating member role failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}

// RemoveMember ejects a member from the organisation, refusing to remove the
// caller themselves or the last owner. Manager-only.
func RemoveMember(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		actor, ok := requireManager(db, w, r)
		if !ok {
			return
		}

		vars := mux.Vars(r)
		memberId, err := uuid.Parse(vars["user_id"])
		if err != nil {
			http.Error(w, "invalid user id", http.StatusBadRequest)
			return
		}
		if memberId == actor.Id {
			http.Error(w, "you cannot remove yourself", http.StatusBadRequest)
			return
		}

		target, err := queries.GetUser(r.Context(), db, memberId)
		if err != nil || target.OrganisationId != actor.OrganisationId {
			http.Error(w, "member not found", http.StatusNotFound)
			return
		}
		if target.Role == types.RoleOwner {
			if actor.Role != types.RoleOwner {
				http.Error(w, "only an owner can remove an owner", http.StatusForbidden)
				return
			}
			others, _ := queries.CountOtherOwners(r.Context(), db, actor.OrganisationId, target.Id)
			if others == 0 {
				http.Error(w, "cannot remove the last owner", http.StatusBadRequest)
				return
			}
		}

		err = queries.EjectMember(r.Context(), db, actor.OrganisationId, memberId)
		if err != nil {
			slog.Error("removing member failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		JSON(w, http.StatusOK, map[string]string{"status": "success"})
	}
}
