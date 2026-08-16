package controlplane

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/variables"
)

// authConfigWithApp builds a controlplane app identity with a real key, so the
// jwt the token request signs is one the code actually produces rather than a
// stub around it.
func authConfigWithApp(t *testing.T) variables.ServerServiceConfiguration {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	encoded := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	return variables.ServerServiceConfiguration{GithubAppId: "123", GithubAppPrivateKey: string(encoded)}
}

// The setup callback used to be a bare GET acting on the caller's organisation:
// no nonce, no role check. A link was enough to rebind somebody else's
// installation, or clear it, which silently stops a private repo syncing.
func TestGithubAppSetupRequiresItsOwnState(t *testing.T) {

	// authDB nil keeps the manager gate open (memory mode), so what is under test
	// here is the nonce on its own.
	cp := NewControlplane(nil, nil)

	cases := []struct {
		name    string
		cookie  string
		query   string
		accepts bool
	}{
		{"no cookie at all", "", "abc", false},
		{"cookie but no query", "abc", "", false},
		{"mismatched", "abc", "def", false},
		{"empty on both sides", "", "", false},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, "/git-source/github/setup?installation_id=42&setup_action=install&state="+testCase.query, nil)
			if testCase.cookie != "" {
				request.AddCookie(&http.Cookie{Name: installStateCookie, Value: testCase.cookie})
			}
			recorder := httptest.NewRecorder()

			cp.githubAppSetup(recorder, request)

			location := recorder.Header().Get("Location")
			rejected := strings.Contains(location, "error=")
			if rejected == testCase.accepts {
				t.Errorf("redirect = %q, want the request %s", location, map[bool]string{true: "accepted", false: "rejected"}[testCase.accepts])
			}
			// However it ends, the nonce is spent: the cookie is cleared so it
			// cannot be replayed against a second installation id.
			cleared := false
			for _, cookie := range recorder.Result().Cookies() {
				if cookie.Name == installStateCookie && cookie.MaxAge < 0 {
					cleared = true
				}
			}
			if !cleared {
				t.Error("the state cookie was not cleared")
			}
		})
	}
}

// The install redirect is what sets the nonce, and it has to reach GitHub on the
// URL for the callback to have anything to compare against.
func TestGithubAppInstallSetsState(t *testing.T) {

	cp := NewControlplane(nil, nil)
	if !cp.appConfigured() {
		t.Skip("no github app configured in this build's defaults")
	}

	recorder := httptest.NewRecorder()
	cp.githubAppInstall(recorder, httptest.NewRequest(http.MethodGet, "/git-source/github/install", nil))

	var state string
	for _, cookie := range recorder.Result().Cookies() {
		if cookie.Name == installStateCookie {
			state = cookie.Value
		}
	}
	if state == "" {
		t.Fatal("no state cookie was set")
	}
	if !strings.Contains(recorder.Header().Get("Location"), "state="+state) {
		t.Errorf("the install url does not carry the state: %q", recorder.Header().Get("Location"))
	}
}

func TestGithubRepoPath(t *testing.T) {

	cases := map[string]string{
		"https://github.com/acme/config":     "acme/config",
		"https://github.com/acme/config.git": "acme/config",
		"https://github.com/acme/config/":    "acme/config",
		"http://github.com/acme/config":      "acme/config",
		"git@github.com:acme/config.git":     "acme/config",
		// Not a github repository url: an installation is a github concept, so
		// there is nothing these could legitimately be bound to.
		"https://gitlab.com/acme/config":           "",
		"/srv/config":                              "",
		"https://github.com/acme":                  "",
		"https://github.com/acme/config/tree/main": "",
		"": "",
	}

	for repo, want := range cases {
		if got := githubRepoPath(repo); got != want {
			t.Errorf("githubRepoPath(%q) = %q, want %q", repo, got, want)
		}
	}
}

// The setup callback takes an installation_id from a query string. The nonce
// proves this browser started the install; it proves nothing about whose
// installation the id names, so a guessable integer plus a git source url was
// otherwise enough to have konfig clone through a stranger's.
//
// The check verifies access to *this repository* rather than ownership of the
// installation, which is what lets one installation legitimately serve two konfig
// organisations - the case that made refusing an already-bound id the wrong fix.
func TestInstallationMustBeAbleToReadTheSourceRepository(t *testing.T) {

	var requested string
	github := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/access_tokens"):
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, `{"token":"ghs_test","expires_at":"2099-01-01T00:00:00Z"}`)
		case strings.HasPrefix(r.URL.Path, "/repos/"):
			requested = r.URL.Path
			// GitHub answers 404 rather than 403 for a repository a credential
			// cannot see, so a token cannot be used to enumerate private repos.
			if r.URL.Path == "/repos/acme/config" {
				w.WriteHeader(http.StatusOK)
				fmt.Fprint(w, `{"full_name":"acme/config"}`)
				return
			}
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer github.Close()

	previous := githubAPI
	githubAPI = github.URL
	defer func() { githubAPI = previous }()

	cp := &Controlplane{
		installTokens: map[int64]cachedInstallationToken{},
		authConfig:    authConfigWithApp(t),
	}

	// The installation can read the repo the source points at: allowed, whoever
	// else may also be using that installation.
	if err := cp.installationCanRead(42, "https://github.com/acme/config"); err != nil {
		t.Errorf("an installation with access to the repository was refused: %v", err)
	}
	if requested != "/repos/acme/config" {
		t.Errorf("checked %q rather than the source repository", requested)
	}

	// Somebody else's installation: it mints a token (the app is the same app),
	// and that token cannot see this repository.
	err := cp.installationCanRead(43, "https://github.com/someone-else/private")
	if err == nil {
		t.Fatal("an installation with no access to the repository was accepted")
	}
	if !strings.Contains(err.Error(), "someone-else/private") {
		t.Errorf("the refusal does not name the repository: %v", err)
	}

	// A non-GitHub source cannot have a GitHub installation bound to it at all,
	// and must be refused before any request is made.
	if err := cp.installationCanRead(42, "https://gitlab.com/acme/config"); err == nil {
		t.Error("an installation was bound to a repository on another forge")
	}
}
