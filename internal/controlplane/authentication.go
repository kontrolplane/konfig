package controlplane

import (
	"log/slog"
	"net/http"

	"github.com/kontrolplane/konfig/pkg/handlers"
)

// authenticationMethods reports which sign-in methods this controlplane offers,
// so the web client renders only the ones that work: GitHub OAuth needs an app
// configured, username/password needs BASIC_AUTH_USER/PASSWORD, and a
// controlplane with no database has authentication off entirely (both false,
// enabled false: the console needs no sign-in at all).
//
// Public, like /health: it is read before a session exists. It reveals only
// which doors exist, never a credential.
func (cp *Controlplane) authenticationMethods(w http.ResponseWriter, r *http.Request) {

	methods := map[string]bool{"enabled": false, "github": false, "basic": false}

	if cp.authDB != nil {
		cfg := cp.authConfig
		methods["enabled"] = true
		methods["github"] = cfg.GithubClientId != "" && cfg.GithubClientSecret != ""
		methods["basic"] = cfg.BasicAuthUser != "" && cfg.BasicAuthPassword != ""
	}

	if err := handlers.JSON(w, http.StatusOK, methods); err != nil {
		slog.Error("json encode unsuccessful", slog.Any("error", err))
	}
}
