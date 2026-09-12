package handlers

import (
	"net/http"
	"strings"
	"time"

	"github.com/kontrolplane/konfig/pkg/variables"
)

// SessionCookieName is the cookie the console authenticates with.
const SessionCookieName = "Authorization"

// sessionCookie builds the session cookie, in one place rather than in the four
// handlers that hand out a session.
//
// SameSite=Lax is the part that was missing. Without it the attribute is
// unset, and although every current browser defaults to Lax, "defaults to" is
// not a policy - it is a behaviour that can change, and an unset attribute says
// nothing about what this deployment intended. Stating it makes the cookie
// unavailable to cross-site requests as a matter of the server's decision. Lax
// rather than Strict because the GitHub OAuth callback is a cross-site
// navigation back into the console, and Strict would drop the cookie it just
// set.
//
// Secure follows the deployment: on an https console the cookie never travels
// in clear, and on the http one the quickstart describes, setting it would make
// the browser discard the cookie and sign-in would simply not work.
//
// HttpOnly stays false, and that is a real exposure rather than an oversight:
// any script running on the console page can read the fleet's session token. It
// cannot be flipped here alone, because the console reads this cookie to decode
// its own account - id, organisation, role, name - and clears it on sign-out.
// Closing it means the server exposing the account over an endpoint and owning
// logout, which is a change to how the console authenticates rather than a
// cookie attribute.
func sessionCookie(cfg variables.ServerServiceConfiguration, token string) *http.Cookie {
	return &http.Cookie{
		Name:     SessionCookieName,
		Value:    token,
		Path:     "/",
		Expires:  time.Now().Add(time.Hour * time.Duration(cfg.JwtTokenExpiry)),
		HttpOnly: false,
		Secure:   servedOverTLS(cfg),
		SameSite: http.SameSiteLaxMode,
	}
}

// servedOverTLS reports whether this deployment's console is on https, which is
// what decides whether the session cookie may be marked Secure.
func servedOverTLS(cfg variables.ServerServiceConfiguration) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(cfg.FrontendURL)), "https://")
}
