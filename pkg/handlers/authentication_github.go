package handlers

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/variables"
)

const (
	githubAuthorizeURL   = "https://github.com/login/oauth/authorize"
	githubTokenURL       = "https://github.com/login/oauth/access_token"
	githubUserURL        = "https://api.github.com/user"
	githubUserEmailsURL  = "https://api.github.com/user/emails"
	oauthStateCookieName = "oauth_state"
)

// GithubLogin redirects the browser to GitHub's consent screen. A random state
// is stashed in a short-lived cookie and re-checked on callback (CSRF guard).
// githubClient bounds the OAuth round trips. http.DefaultClient has no timeout,
// so a GitHub outage held a sign-in request open for as long as the browser waited.
var githubClient = &http.Client{Timeout: 30 * time.Second}

func GithubLogin(cfg variables.ServerServiceConfiguration) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		state, err := randomState()
		if err != nil {
			slog.Error("generating oauth state failed", slog.Any("error", err))
			http.Error(w, "Something went wrong on our end. Please try again.", http.StatusInternalServerError)
			return
		}

		http.SetCookie(w, &http.Cookie{
			Name:     oauthStateCookieName,
			Value:    state,
			Path:     "/",
			MaxAge:   600,
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
		})

		query := url.Values{}
		query.Set("client_id", cfg.GithubClientId)
		query.Set("redirect_uri", cfg.GithubCallbackURL)
		query.Set("scope", "read:user user:email")
		query.Set("state", state)

		http.Redirect(w, r, githubAuthorizeURL+"?"+query.Encode(), http.StatusFound)
	}
}

// GithubCallback completes the code exchange, provisions the user on first
// login, sets the Authorization cookie, and sends the browser back to the app.
//
// External calls to GitHub - bound them so a hung request can't wedge the
// handler. Pull the persisted user so the token carries the current name
// (which the user may have edited on a previous session), not just the
// GitHub profile.
func GithubCallback(cfg variables.ServerServiceConfiguration, db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		stateCookie, err := r.Cookie(oauthStateCookieName)
		if err != nil || stateCookie.Value == "" || stateCookie.Value != r.URL.Query().Get("state") {
			slog.Error("oauth state mismatch")
			http.Error(w, "Invalid authentication state. Please try signing in again.", http.StatusBadRequest)
			return
		}

		code := r.URL.Query().Get("code")
		if code == "" {
			http.Error(w, "Missing authorization code.", http.StatusBadRequest)
			return
		}

		callCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()

		token, err := exchangeGithubCode(callCtx, cfg, code)
		if err != nil {
			slog.Error("github token exchange failed", slog.Any("error", err))
			http.Error(w, "Could not sign in with GitHub. Please try again.", http.StatusBadGateway)
			return
		}

		profile, err := fetchGithubProfile(callCtx, token)
		if err != nil {
			slog.Error("fetching github profile failed", slog.Any("error", err))
			http.Error(w, "Could not sign in with GitHub. Please try again.", http.StatusBadGateway)
			return
		}

		organisationId, userId, err := queries.FindOrCreateOAuthUser(r.Context(), db, "github", profile.id, profile.email, profile.name, profile.avatarURL, cfg.AgentEnrolmentToken)
		if err != nil {
			slog.Error("provisioning github user failed", slog.Any("error", err))
			http.Error(w, "Something went wrong on our end. Please try again.", http.StatusInternalServerError)
			return
		}

		user, err := queries.GetUser(r.Context(), db, userId)
		if err != nil {
			slog.Error("loading user for token failed", slog.Any("error", err))
			http.Error(w, "Something went wrong on our end. Please try again.", http.StatusInternalServerError)
			return
		}

		jwtToken, err := issueToken(cfg, userId.String(), organisationId.String(), profile.email, user.FirstName, user.LastName, user.Role)
		if err != nil {
			slog.Error("token generation failed", slog.Any("error", err))
			http.Error(w, "Something went wrong on our end. Please try again.", http.StatusInternalServerError)
			return
		}

		http.SetCookie(w, &http.Cookie{
			Name:     "Authorization",
			Value:    jwtToken,
			Path:     "/",
			Expires:  time.Now().Add(time.Hour * time.Duration(cfg.JwtTokenExpiry)),
			HttpOnly: false,
		})
		http.SetCookie(w, &http.Cookie{Name: oauthStateCookieName, Value: "", Path: "/", MaxAge: -1})

		http.Redirect(w, r, strings.TrimRight(cfg.FrontendURL, "/")+"/", http.StatusFound)
	}
}

// randomState generates the random value used as the OAuth CSRF state.
func randomState() (string, error) {

	buf := make([]byte, 32)

	_, err := rand.Read(buf)
	if err != nil {
		return "", err
	}

	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// exchangeGithubCode trades the OAuth authorization code for a GitHub access token.
func exchangeGithubCode(ctx context.Context, cfg variables.ServerServiceConfiguration, code string) (string, error) {

	form := url.Values{}
	form.Set("client_id", cfg.GithubClientId)
	form.Set("client_secret", cfg.GithubClientSecret)
	form.Set("code", code)
	form.Set("redirect_uri", cfg.GithubCallbackURL)

	requestBody := strings.NewReader(form.Encode())
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, githubTokenURL, requestBody)
	if err != nil {
		return "", err
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.Header.Set("Accept", "application/json")

	response, err := githubClient.Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()

	var body struct {
		AccessToken string `json:"access_token"`
		Error       string `json:"error_description"`
	}
	err = json.NewDecoder(response.Body).Decode(&body)
	if err != nil {
		return "", err
	}
	if body.AccessToken == "" {
		return "", fmt.Errorf("github returned no access token: %s", body.Error)
	}

	return body.AccessToken, nil
}

type githubProfile struct {
	id        string
	email     string
	name      string
	avatarURL string
}

// fetchGithubProfile loads the authenticated GitHub user and resolves a usable
// email address for them.
//
// GitHub returns a null email when the user keeps it private; fall back to
// their primary verified address.
func fetchGithubProfile(ctx context.Context, token string) (githubProfile, error) {

	var profile githubProfile

	var user struct {
		Id        int64  `json:"id"`
		Login     string `json:"login"`
		Name      string `json:"name"`
		Email     string `json:"email"`
		AvatarURL string `json:"avatar_url"`
	}
	err := githubGet(ctx, githubUserURL, token, &user)
	if err != nil {
		return profile, err
	}

	profile.id = strconv.FormatInt(user.Id, 10)
	profile.name = user.Name
	if profile.name == "" {
		profile.name = user.Login
	}
	profile.email = user.Email
	profile.avatarURL = user.AvatarURL

	if profile.email == "" {
		var emails []struct {
			Email    string `json:"email"`
			Primary  bool   `json:"primary"`
			Verified bool   `json:"verified"`
		}
		err = githubGet(ctx, githubUserEmailsURL, token, &emails)
		if err != nil {
			return profile, err
		}
		for _, entry := range emails {
			if entry.Primary && entry.Verified {
				profile.email = entry.Email
				break
			}
		}
	}

	if profile.email == "" {
		return profile, fmt.Errorf("no verified email available from github")
	}

	return profile, nil
}

// githubGet performs an authenticated GET against the GitHub API and decodes
// the JSON response into dst.
func githubGet(ctx context.Context, endpoint, token string, dst any) error {

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Accept", "application/vnd.github+json")

	response, err := githubClient.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusOK {
		limitedBody := io.LimitReader(response.Body, 512)
		snippet, _ := io.ReadAll(limitedBody)
		return fmt.Errorf("github %s returned %d: %s", endpoint, response.StatusCode, snippet)
	}

	return json.NewDecoder(response.Body).Decode(dst)
}
