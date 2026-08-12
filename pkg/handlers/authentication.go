package handlers

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// issueToken mints the Authorization JWT the rest of the app reads (middleware
// + client both decode user_id / organisation_id / email from it).
func issueToken(cfg variables.ServerServiceConfiguration, userId, organisationId, email, firstName, lastName, role string) (string, error) {
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"user_id":         userId,
		"organisation_id": organisationId,
		"email":           email,
		"first_name":      firstName,
		"last_name":       lastName,
		"role":            role,
		"exp":             time.Now().Add(time.Hour * time.Duration(cfg.JwtTokenExpiry)).Unix(),
		"iat":             time.Now().Unix(),
		"alg":             "HS256",
	})
	return token.SignedString([]byte(cfg.JwtSigningToken))
}

// Logout clears the Authorization cookie so the browser session ends.
func Logout() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		http.SetCookie(w, &http.Cookie{
			Name:    "Authorization",
			Value:   "",
			Path:    "/",
			Expires: time.Unix(0, 0),
			MaxAge:  -1,
		})

		err := JSON(w, http.StatusOK, map[string]string{"status": "success"})
		if err != nil {
			slog.Error("json encode unsuccessful", slog.Any("error", err))
			http.Error(w, "Something went wrong on our end. Please try again.", http.StatusInternalServerError)
			return
		}
	}
}
