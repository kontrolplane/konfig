package handlers

import (
	"crypto/subtle"
	"database/sql"
	"log/slog"
	"net/http"
	"time"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// BasicLogin authenticates an HTTP Basic username/password against the
// controlplane's configured BASIC_AUTH_USER / BASIC_AUTH_PASSWORD, provisions a
// local user (and personal org) on first login, and returns a session JWT: the
// same cookie the browser gets, plus a {"token": …} body the CLI can store.
//
// It exists so the CLI and API can authenticate without GitHub OAuth, which
// makes an auth-enabled stack usable for local development and testing. The
// route is registered only when both credentials are set.
//
// Constant-time compare so a wrong username and a wrong password cost the
// same; both must match. Reuse the OAuth provisioning path with a "basic"
// provider so a seeded user lands in its seeded org, and a fresh one gets a
// personal org.
func BasicLogin(cfg variables.ServerServiceConfiguration, db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		user, password, ok := r.BasicAuth()
		if !ok {
			w.Header().Set("WWW-Authenticate", `Basic realm="konfig"`)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		userOK := subtle.ConstantTimeCompare([]byte(user), []byte(cfg.BasicAuthUser)) == 1
		passOK := subtle.ConstantTimeCompare([]byte(password), []byte(cfg.BasicAuthPassword)) == 1
		if !userOK || !passOK {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}

		organisationId, userId, err := queries.FindOrCreateOAuthUser(r.Context(), db, "basic", user, user, user, "", cfg.AgentEnrolmentToken)
		if err != nil {
			slog.Error("provisioning basic-auth user failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		record, err := queries.GetUser(r.Context(), db, userId)
		if err != nil {
			slog.Error("loading user for token failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		token, err := issueToken(cfg, userId.String(), organisationId.String(), record.Email, record.FirstName, record.LastName, record.Role)
		if err != nil {
			slog.Error("token generation failed", slog.Any("error", err))
			http.Error(w, "internal server error", http.StatusInternalServerError)
			return
		}

		http.SetCookie(w, &http.Cookie{
			Name:     "Authorization",
			Value:    token,
			Path:     "/",
			Expires:  time.Now().Add(time.Hour * time.Duration(cfg.JwtTokenExpiry)),
			HttpOnly: false,
		})

		err = JSON(w, http.StatusOK, map[string]string{"token": token})
		if err != nil {
			slog.Error("json encode unsuccessful", slog.Any("error", err))
		}
	}
}
