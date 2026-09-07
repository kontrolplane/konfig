package handlers

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/variables"
)

// The state is the CSRF defence for the whole OAuth flow: it is written to a
// cookie on the way out and compared on the way back. Two logins sharing a value
// would let one browser's callback complete another's sign-in, and a short value
// would be guessable, so both properties are pinned rather than assumed from the
// rand call.
func TestRandomStateIsUnguessableAndUnique(t *testing.T) {

	seen := map[string]bool{}

	for range 64 {
		state, err := randomState()
		if err != nil {
			t.Fatal(err)
		}
		if seen[state] {
			t.Fatalf("randomState repeated %q; two sign-ins would share a CSRF token", state)
		}
		seen[state] = true

		decoded, err := base64.RawURLEncoding.DecodeString(state)
		if err != nil {
			t.Fatalf("state %q is not url-safe base64, so it cannot survive a query string: %v", state, err)
		}
		if len(decoded) != 32 {
			t.Fatalf("state carries %d bytes of entropy, want 32", len(decoded))
		}
	}
}

// GithubLogin has one job beyond redirecting: stash the state where the callback
// can find it. The cookie has to be HttpOnly (script must not read the CSRF
// token) and Lax (GitHub redirects back cross-site, and Strict would drop it
// exactly when the callback needs it - the flow would fail on every login).
func TestGithubLoginStashesTheStateAndRedirects(t *testing.T) {

	cfg := variables.ServerServiceConfiguration{
		GithubClientId:    "client-id",
		GithubCallbackURL: "https://konfig.example/authentication/github/callback",
	}

	recorder := httptest.NewRecorder()
	GithubLogin(cfg)(recorder, httptest.NewRequest(http.MethodGet, "/authentication/github", nil))

	if recorder.Code != http.StatusFound {
		t.Fatalf("status = %d, want 302", recorder.Code)
	}

	var state *http.Cookie
	for _, cookie := range recorder.Result().Cookies() {
		if cookie.Name == oauthStateCookieName {
			state = cookie
		}
	}
	if state == nil {
		t.Fatal("no state cookie was set, so the callback has nothing to compare against")
	}
	if state.Value == "" {
		t.Error("the state cookie is empty; the callback treats that as a mismatch")
	}
	if !state.HttpOnly {
		t.Error("the state cookie is readable from script")
	}
	if state.SameSite != http.SameSiteLaxMode {
		t.Errorf("SameSite = %v, want Lax so GitHub's redirect back still carries it", state.SameSite)
	}
	if state.MaxAge <= 0 {
		t.Errorf("MaxAge = %d, want a short positive lifetime", state.MaxAge)
	}

	location, err := url.Parse(recorder.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	if location.Scheme+"://"+location.Host+location.Path != githubAuthorizeURL {
		t.Errorf("redirected to %q, want GitHub's authorize endpoint", location)
	}

	query := location.Query()
	if query.Get("state") != state.Value {
		t.Errorf("the redirect carries state %q but the cookie holds %q", query.Get("state"), state.Value)
	}
	if query.Get("client_id") != "client-id" {
		t.Errorf("client_id = %q, want the configured one", query.Get("client_id"))
	}
	if query.Get("redirect_uri") != cfg.GithubCallbackURL {
		t.Errorf("redirect_uri = %q, want the configured callback", query.Get("redirect_uri"))
	}
	// Without user:email the profile fetch cannot resolve a private address and
	// the sign-in fails at the last step, after consent has already been given.
	if scope := query.Get("scope"); !strings.Contains(scope, "user:email") {
		t.Errorf("scope = %q, want it to include user:email", scope)
	}
}

// The callback's guards are the only thing between an attacker-supplied code and
// a provisioned session, and they must all fire before the handler touches the
// database - a nil db here is the assertion that they do. A callback that
// reached GitHub or the DB with a mismatched state would be the CSRF the state
// exists to prevent.
func TestGithubCallbackRefusesBeforeReachingTheDatabase(t *testing.T) {

	cfg := variables.ServerServiceConfiguration{GithubClientId: "client-id"}

	cases := []struct {
		name   string
		cookie string
		query  string
		want   int
	}{
		{"no state cookie", "", "?state=abc&code=xyz", http.StatusBadRequest},
		{"empty state cookie", "", "?state=&code=xyz", http.StatusBadRequest},
		{"state mismatch", "expected", "?state=forged&code=xyz", http.StatusBadRequest},
		{"no state in the callback", "expected", "?code=xyz", http.StatusBadRequest},
		{"state matches but no code", "expected", "?state=expected", http.StatusBadRequest},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {

			request := httptest.NewRequest(http.MethodGet, "/authentication/github/callback"+tc.query, nil)
			if tc.cookie != "" {
				request.AddCookie(&http.Cookie{Name: oauthStateCookieName, Value: tc.cookie})
			}
			recorder := httptest.NewRecorder()

			GithubCallback(cfg, nil)(recorder, request)

			if recorder.Code != tc.want {
				t.Errorf("status = %d, want %d", recorder.Code, tc.want)
			}
			for _, cookie := range recorder.Result().Cookies() {
				if cookie.Name == "Authorization" && cookie.Value != "" {
					t.Error("a refused callback still minted a session cookie")
				}
			}
		})
	}
}

// githubGet is the shared transport for both GitHub reads, so its failure
// handling decides what the callback reports. A non-200 has to become an error
// rather than an empty decode: silently accepting a 401 body would provision a
// user with a blank GitHub id, which collides with every other blank one.
func TestGithubGetTurnsNonOKIntoAnError(t *testing.T) {

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		w.Write([]byte(`{"message":"Bad credentials"}`))
	}))
	defer server.Close()

	var target map[string]any
	err := githubGet(context.Background(), server.URL, "token", &target)
	if err == nil {
		t.Fatal("a 401 from GitHub was treated as success")
	}
	// The status and a snippet of the body both belong in the log line: without
	// them a failed sign-in is indistinguishable from a network problem.
	if !strings.Contains(err.Error(), "401") {
		t.Errorf("error %q does not name the status", err)
	}
	if !strings.Contains(err.Error(), "Bad credentials") {
		t.Errorf("error %q does not carry GitHub's explanation", err)
	}
}

// The other half of githubGet: the request must be authenticated as GitHub
// expects, or every call comes back as an unauthenticated rate-limited 403.
func TestGithubGetSendsBearerTokenAndDecodes(t *testing.T) {

	var authorization, accept string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authorization = r.Header.Get("Authorization")
		accept = r.Header.Get("Accept")
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"login":"ada","id":42}`))
	}))
	defer server.Close()

	var target struct {
		Login string `json:"login"`
		Id    int64  `json:"id"`
	}
	if err := githubGet(context.Background(), server.URL, "secret-token", &target); err != nil {
		t.Fatal(err)
	}

	if authorization != "Bearer secret-token" {
		t.Errorf("Authorization = %q, want a bearer token", authorization)
	}
	if !strings.Contains(accept, "github") {
		t.Errorf("Accept = %q, want GitHub's versioned media type", accept)
	}
	if target.Login != "ada" || target.Id != 42 {
		t.Errorf("decoded %+v, want the body the server sent", target)
	}
}

// A cancelled context has to abort the round trip rather than run to the
// client's timeout: the callback bounds its GitHub calls at ten seconds so a
// GitHub outage cannot hold a sign-in request open, and that bound only holds if
// the context reaches the transport.
func TestGithubGetHonoursContextCancellation(t *testing.T) {

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer server.Close()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	var target map[string]any
	if err := githubGet(ctx, server.URL, "token", &target); err == nil {
		t.Error("a cancelled context did not abort the GitHub call")
	}
}
