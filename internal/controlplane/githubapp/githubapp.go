// Package githubapp is konfig's identity as a GitHub App: the credential that
// lets the controlplane clone an organisation's private configuration repo.
//
// It holds no database and calls nothing back. What it owns is the app's own
// credentials and two caches - installation access tokens, which last about an
// hour, and the app's install URL, which never changes - so a git-sync sweep
// across many organisations mints one token per installation rather than one per
// organisation per cycle.
package githubapp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// App is a configured GitHub App, or an unconfigured one: with no id and key it
// reports Configured() == false and every deployment that clones only public
// repos or local paths runs with exactly that.
type App struct {
	appId         string
	privateKeyPEM string

	// tokens caches installation access tokens per installation id (they last
	// about an hour), so a git-sync sweep does not mint one per org per cycle.
	tokenMu sync.Mutex
	tokens  map[int64]cachedToken

	// installURL is the app's install URL, derived once from the app's html_url
	// so no slug need be configured; it never changes.
	installURLMu sync.Mutex
	installURL   string
}

// cachedToken is an installation access token and its expiry.
type cachedToken struct {
	token  string
	expiry time.Time
}

// New returns the app identified by appId and the PEM-encoded private key. Both
// empty is valid and means no app is configured.
func New(appId, privateKeyPEM string) *App {
	return &App{
		appId:         appId,
		privateKeyPEM: privateKeyPEM,
		tokens:        map[int64]cachedToken{},
	}
}

// githubAPI is GitHub's REST base. A var so tests can point it at a stub.
// API is GitHub's REST base. A var so tests can point it at a stub.
var API = "https://api.github.com"

// appConfigured reports whether a GitHub App is set up for cloning private
// repos. Without it, installation-based sync is disabled and only public repos
// and local paths clone.
// githubClient bounds every call to GitHub's API. http.DefaultClient has no
// timeout at all, so an unresponsive api.github.com held the handler (and, on the
// sync path, the poll loop) open indefinitely.
//
// A timeout is a ceiling, though, not cancellation: it fires thirty seconds after
// the request started whatever the caller is doing in the meantime. So every call
// in this package also carries its caller's context, and a browser that navigated
// away or a plan whose CI job gave up releases the socket and the goroutine
// waiting on it immediately instead of at the ceiling. That is why nothing here
// builds a request with http.NewRequest.
var githubClient = &http.Client{Timeout: 30 * time.Second}

func (a *App) Configured() bool {
	return a.appId != "" && a.privateKeyPEM != ""
}

// appJWT builds the short-lived RS256 JWT that authenticates as the GitHub App
// itself (not an installation). GitHub allows at most 10 minutes; the backdated
// iat absorbs minor clock skew between us and GitHub.
func appJWT(appId, privateKeyPEM string) (string, error) {

	key, err := jwt.ParseRSAPrivateKeyFromPEM([]byte(privateKeyPEM))
	if err != nil {
		return "", fmt.Errorf("parsing app private key: %w", err)
	}

	now := time.Now()
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"iss": appId,
		"iat": now.Add(-30 * time.Second).Unix(),
		"exp": now.Add(9 * time.Minute).Unix(),
	})

	signed, err := token.SignedString(key)
	if err != nil {
		return "", fmt.Errorf("signing app jwt: %w", err)
	}
	return signed, nil
}

// fetchInstallationToken exchanges the app JWT for an installation access token,
// which is scoped to the repos the app was granted and expires in about an hour.
func fetchInstallationToken(ctx context.Context, appId, privateKeyPEM string, installationId int64) (string, time.Time, error) {

	appToken, err := appJWT(appId, privateKeyPEM)
	if err != nil {
		return "", time.Time{}, err
	}

	url := fmt.Sprintf("%s/app/installations/%d/access_tokens", API, installationId)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, url, nil)
	if err != nil {
		return "", time.Time{}, err
	}
	request.Header.Set("Authorization", "Bearer "+appToken)
	request.Header.Set("Accept", "application/vnd.github+json")

	response, err := githubClient.Do(request)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("requesting installation token: %w", err)
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusCreated {
		// GitHub puts the actual reason in the body - a bad JWT, clock skew, a
		// suspended installation - and discarding it left an operator with a bare
		// "401 Unauthorized" and nothing to act on.
		detail, _ := io.ReadAll(io.LimitReader(response.Body, 512))
		reason := strings.TrimSpace(string(detail))
		if reason == "" {
			return "", time.Time{}, fmt.Errorf("installation token request failed: %s", response.Status)
		}
		return "", time.Time{}, fmt.Errorf("installation token request failed: %s: %s", response.Status, reason)
	}

	var body struct {
		Token     string    `json:"token"`
		ExpiresAt time.Time `json:"expires_at"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		return "", time.Time{}, fmt.Errorf("decoding installation token: %w", err)
	}
	return body.Token, body.ExpiresAt, nil
}

// installationTokenFor returns a valid installation token for the installation,
// fetching a fresh one when the cached token is missing or within a minute of
// expiry. Tokens are cached per installation so a poll sweep does not mint one
// per org every cycle.
func (a *App) InstallationToken(ctx context.Context, installationId int64) (string, error) {

	a.tokenMu.Lock()
	defer a.tokenMu.Unlock()

	if cached, ok := a.tokens[installationId]; ok && time.Until(cached.expiry) > time.Minute {
		return cached.token, nil
	}

	token, expiry, err := fetchInstallationToken(ctx, a.appId, a.privateKeyPEM, installationId)
	if err != nil {
		// Drop whatever is cached for this installation.
		//
		// Only successes were cached, which sounds conservative and is the
		// opposite: a token GitHub revoked mid-life stayed in the map, kept
		// passing the expiry check above, and was handed to every clone for up to
		// fifty-nine minutes - every one of them a 401 - with no way back short of
		// restarting the controlplane.
		delete(a.tokens, installationId)
		return "", err
	}

	a.tokens[installationId] = cachedToken{token: token, expiry: expiry}
	return token, nil
}

// gitAuthHeaderEnv returns the git env that clones an authenticated HTTPS repo
// with the installation token. The token rides an http.extraHeader passed via
// GIT_CONFIG_* env (git 2.31+), so it never appears in the process argv or in
// the stored repo URL, only in the controlplane's environment for the clone.
func AuthHeaderEnv(token string) []string {
	credentials := base64.StdEncoding.EncodeToString([]byte("x-access-token:" + token))
	return []string{
		"GIT_CONFIG_COUNT=1",
		"GIT_CONFIG_KEY_0=http.extraHeader",
		"GIT_CONFIG_VALUE_0=Authorization: Basic " + credentials,
	}
}

// appInstallURL is where the operator installs the GitHub App on their account
// so the controlplane can clone their private repos. It is derived from the
// app's own html_url (GET /app), so the operator never configures a slug; the
// url never changes, so it is fetched once and cached.
func (a *App) InstallURL(ctx context.Context) (string, error) {

	a.installURLMu.Lock()
	defer a.installURLMu.Unlock()

	if a.installURL != "" {
		return a.installURL, nil
	}

	appToken, err := appJWT(a.appId, a.privateKeyPEM)
	if err != nil {
		return "", err
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, API+"/app", nil)
	if err != nil {
		return "", err
	}
	request.Header.Set("Authorization", "Bearer "+appToken)
	request.Header.Set("Accept", "application/vnd.github+json")

	response, err := githubClient.Do(request)
	if err != nil {
		return "", fmt.Errorf("requesting app metadata: %w", err)
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("app metadata request failed: %s", response.Status)
	}

	var body struct {
		HTMLURL string `json:"html_url"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		return "", fmt.Errorf("decoding app metadata: %w", err)
	}

	a.installURL = body.HTMLURL + "/installations/new"
	return a.installURL, nil
}

// githubOwner extracts the account (owner) from a GitHub HTTPS repo URL, or ""
// when the repo is not an api-cloneable github.com URL (a local path, another
// forge, an ssh remote).
func Owner(repo string) string {
	for _, prefix := range []string{"https://github.com/", "http://github.com/"} {
		if rest, ok := strings.CutPrefix(repo, prefix); ok {
			owner, _, _ := strings.Cut(rest, "/")
			return owner
		}
	}
	return ""
}

// installationForOwner finds the app's installation on an account (org or user)
// by listing the app's installations. It lets the controlplane resolve a private
// repo's installation from the app credentials alone, so a purged database (which
// drops the recorded installation id) recovers on the next sync without the
// operator reinstalling the app or re-running the connect flow.
func (a *App) InstallationForOwner(ctx context.Context, owner string) (int64, error) {

	appToken, err := appJWT(a.appId, a.privateKeyPEM)
	if err != nil {
		return 0, err
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, API+"/app/installations?per_page=100", nil)
	if err != nil {
		return 0, err
	}
	request.Header.Set("Authorization", "Bearer "+appToken)
	request.Header.Set("Accept", "application/vnd.github+json")

	response, err := githubClient.Do(request)
	if err != nil {
		return 0, fmt.Errorf("listing app installations: %w", err)
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("app installations request failed: %s", response.Status)
	}

	var installations []struct {
		Id      int64 `json:"id"`
		Account struct {
			Login string `json:"login"`
		} `json:"account"`
	}
	if err := json.NewDecoder(response.Body).Decode(&installations); err != nil {
		return 0, fmt.Errorf("decoding app installations: %w", err)
	}

	for _, installation := range installations {
		if strings.EqualFold(installation.Account.Login, owner) {
			return installation.Id, nil
		}
	}
	return 0, fmt.Errorf("app is not installed on %q", owner)
}

// redactToken removes an installation token from text (e.g. git's error output)
// so it never reaches logs or the git-source status shown in the UI.
func RedactToken(text, token string) string {
	if token == "" {
		return text
	}
	return strings.ReplaceAll(text, token, "***")
}

// githubRepoPath returns the "owner/name" of a GitHub repository url, or empty
// when the url is not one. The .git suffix is optional in a clone url and is not
// part of the API path.
// A path with more segments is not a repository url.
func RepoPath(repo string) string {

	for _, prefix := range []string{"https://github.com/", "http://github.com/", "git@github.com:"} {
		rest, ok := strings.CutPrefix(repo, prefix)
		if !ok {
			continue
		}
		rest = strings.TrimSuffix(strings.TrimSuffix(rest, "/"), ".git")
		owner, name, found := strings.Cut(rest, "/")
		if !found || owner == "" || name == "" {
			return ""
		}
		if strings.Contains(name, "/") {
			return ""
		}
		return owner + "/" + name
	}
	return ""
}

// installationCanRead reports whether an installation actually grants access to
// the repository a git source points at.
//
// This is the answer to a question the roadmap left open. `/git-source/github/setup`
// takes an `installation_id` from the query string, and while the CSRF fix
// established that the *caller* meant to bind something, nothing established that
// the id was theirs: a guessable integer plus a git source url was enough to ask
// konfig to clone through somebody else's installation.
//
// The obvious defences are both wrong. Refusing an id already bound to another
// organisation breaks the setup the roadmap named - one installation legitimately
// serving two konfig orgs - and verifying that the *caller* owns the installation
// asks a question GitHub will not answer about an app installation. So the check
// is neither: konfig does not care who owns the installation, it cares whether
// this installation can read this repository. An installation shared by two orgs
// grants access to both their repositories and passes; an installation belonging
// to a stranger does not grant access to this repository and fails.
//
// GitHub is the authority, which is what makes this a check rather than a
// heuristic: the token is minted for the claimed installation and used to read
// the repository. A 404 is the interesting answer - GitHub returns it rather than
// 403 for a repository a credential cannot see, precisely so a token cannot be
// used to enumerate private repositories.
// Another forge, or a url konfig cannot parse, is refused: an installation is a
// GitHub concept, so there is nothing here it could legitimately be for. A rate
// limit or an outage is not a refusal either - failing closed is still right,
// since binding an installation konfig could not verify is what this exists to
// prevent, but the message must not tell an operator their installation is wrong
// when konfig simply could not ask.
func (a *App) InstallationCanRead(ctx context.Context, installationId int64, repo string) error {

	path := RepoPath(repo)
	if path == "" {
		return fmt.Errorf("a github app installation cannot be bound to %q, which is not a github repository", repo)
	}

	token, err := a.InstallationToken(ctx, installationId)
	if err != nil {
		return fmt.Errorf("that installation could not be used: %w", err)
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, API+"/repos/"+path, nil)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Accept", "application/vnd.github+json")

	response, err := githubClient.Do(request)
	if err != nil {
		return fmt.Errorf("checking repository access: %w", err)
	}
	defer response.Body.Close()

	switch response.StatusCode {
	case http.StatusOK:
		return nil
	case http.StatusNotFound, http.StatusForbidden:
		return fmt.Errorf("that github app installation does not have access to %s: install the app on the account that owns it, and grant it that repository", path)
	default:
		return fmt.Errorf("could not verify that installation's access to %s (github answered %s); try again", path, response.Status)
	}
}
