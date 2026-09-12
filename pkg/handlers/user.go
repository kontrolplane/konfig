package handlers

import (
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// currentUser loads the caller's user record (the authorization source of truth:
// current org + role, fresh from the DB).
func currentUser(db *sql.DB, r *http.Request) (types.User, error) {

	userId := middlewares.GetUserIdentifier(r.Context())

	return queries.GetUser(r.Context(), db, userId)
}

// requireManager loads the caller and ensures they can manage the org (owner/admin).
func requireManager(db *sql.DB, w http.ResponseWriter, r *http.Request) (types.User, bool) {

	user, err := currentUser(db, r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return types.User{}, false
	}

	if !types.IsOrgManager(user.Role) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return types.User{}, false
	}

	return user, true
}

// GetUser returns the authenticated user's own record.
//
// The token is valid but its user is gone (e.g. the database was reset).
// Tell the client to re-authenticate rather than loop on 500s.
func GetUser(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		userId := middlewares.GetUserIdentifier(r.Context())

		user, err := queries.GetUser(r.Context(), db, userId)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				http.Error(w, "Unauthorized", http.StatusUnauthorized)
				return
			}
			slog.Error("fetching user unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		err = JSON(w, http.StatusOK, user)
		if err != nil {
			slog.Error("json encode unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}
	}
}

// UpdateUser updates the authenticated user's own profile and re-mints their
// session cookie so a changed name shows up immediately.
//
// Re-mint the auth cookie so a changed name shows up without re-login (the
// name lives in the JWT). Avatar is not in the token (too large).
func UpdateUser(cfg variables.ServerServiceConfiguration, db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		userId := middlewares.GetUserIdentifier(r.Context())

		var args queries.UpdateUserParams
		err := json.NewDecoder(r.Body).Decode(&args)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		user, err := queries.UpdateUser(r.Context(), db, userId, args)
		if err != nil {
			slog.Error("user update unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		token, tokenErr := issueToken(cfg, user.Id.String(), user.OrganisationId.String(), user.Email, user.FirstName, user.LastName, user.Role)
		if tokenErr != nil {
			slog.Error("token re-mint failed", slog.Any("error", tokenErr))
		} else {
			http.SetCookie(w, &http.Cookie{
				Name:     "Authorization",
				Value:    token,
				Path:     "/",
				Expires:  time.Now().Add(time.Hour * time.Duration(cfg.JwtTokenExpiry)),
				HttpOnly: false,
			})
		}

		err = JSON(w, http.StatusOK, user)
		if err != nil {
			slog.Error("json encode unsuccessful", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}
	}
}
