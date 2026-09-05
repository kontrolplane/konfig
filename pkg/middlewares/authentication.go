// Package middlewares holds the HTTP middleware for the controlplane API,
// notably the JWT authentication middleware.
package middlewares

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/variables"
)

type key string

const (
	UserClaim         key = "user_id"
	OrganisationClaim key = "organisation_id"
	EmailClaim        key = "email"
)

// AuthenticationMiddleware authenticates users: it validates the JWT carried in
// the Authorization cookie and stores the user, organisation, and email claims
// in the request context for handlers to read.
func AuthenticationMiddleware(cfg variables.ServerServiceConfiguration) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {

			cookie, err := r.Cookie("Authorization")
			if err != nil {
				http.Error(w, "Unauthorized", http.StatusUnauthorized)
				return
			}

			authenticated, claims := validateToken(cookie.Value, cfg.JwtSigningToken)
			if !authenticated {
				http.Error(w, "Unauthorized", http.StatusUnauthorized)
				return
			}

			userId, ok := claims["user_id"].(string)
			if !ok {
				http.Error(w, "Unauthorized", http.StatusUnauthorized)
				return
			}

			organisationId, ok := claims["organisation_id"].(string)
			if !ok {
				http.Error(w, "Unauthorized", http.StatusUnauthorized)
				return
			}

			email, ok := claims["email"].(string)
			if !ok {
				http.Error(w, "Unauthorized", http.StatusUnauthorized)
				return
			}

			ctx := r.Context()

			ctx = context.WithValue(ctx, UserClaim, userId)
			ctx = context.WithValue(ctx, OrganisationClaim, organisationId)
			ctx = context.WithValue(ctx, EmailClaim, email)

			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// validateToken parses and verifies an HMAC-signed JWT (with an optional
// "Bearer " prefix) and returns whether it is valid plus its claims.
func validateToken(header string, jwtSigningToken string) (bool, jwt.MapClaims) {

	headerStripped := strings.TrimPrefix(header, "Bearer ")

	token, err := jwt.Parse(headerStripped, func(token *jwt.Token) (interface{}, error) {
		if _, ok := token.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, jwt.ErrSignatureInvalid
		}
		return []byte(jwtSigningToken), nil
	})
	if err != nil {
		return false, nil
	}

	if claims, ok := token.Claims.(jwt.MapClaims); ok && token.Valid {
		if exp, ok := claims["exp"].(float64); ok {
			expiry := time.Unix(int64(exp), 0)
			if expiry.Before(time.Now()) {
				return false, nil
			}
		}

		return true, claims
	}

	return false, nil
}

// GetUserIdentifier returns the authenticated user's id from the request
// context, or uuid.Nil when the claim is absent or malformed.
func GetUserIdentifier(ctx context.Context) uuid.UUID {

	userId, ok := ctx.Value(UserClaim).(string)
	if !ok {
		return uuid.Nil
	}

	identifier, err := uuid.Parse(userId)
	if err != nil {
		return uuid.Nil
	}

	return identifier
}

// GetOrganisationIdentifier returns the authenticated user's organisation id
// from the request context, or uuid.Nil when the claim is absent or malformed.
func GetOrganisationIdentifier(ctx context.Context) uuid.UUID {

	organisationId, ok := ctx.Value(OrganisationClaim).(string)
	if !ok || organisationId == "" {
		return uuid.Nil
	}

	identifier, err := uuid.Parse(organisationId)
	if err != nil {
		return uuid.Nil
	}

	return identifier
}

// GetEmail returns the authenticated user's email from the request context, or
// the empty string when the claim is absent.
func GetEmail(ctx context.Context) string {

	email, ok := ctx.Value(EmailClaim).(string)
	if !ok {
		return ""
	}

	return email
}
