package githubapp

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// testApp builds an app with a real key, so the jwt a token request signs is one
// the code actually produces rather than a stub around it.
func testApp(t *testing.T) *App {
	t.Helper()

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	encoded := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})

	return New("123", string(encoded))
}

// TestAppJWT signs an app JWT and verifies it carries the app id as issuer and
// validates against the matching public key with the expected RS256 method.
func TestAppJWT(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})

	signed, err := appJWT("12345", string(pemBytes))
	if err != nil {
		t.Fatalf("appJWT: %v", err)
	}

	parsed, err := jwt.Parse(signed, func(token *jwt.Token) (interface{}, error) {
		if _, ok := token.Method.(*jwt.SigningMethodRSA); !ok {
			t.Errorf("signing method = %v, want RSA", token.Header["alg"])
		}
		return &key.PublicKey, nil
	})
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if iss, _ := parsed.Claims.GetIssuer(); iss != "12345" {
		t.Errorf("iss = %q, want 12345", iss)
	}
}

func TestRedactToken(t *testing.T) {
	if got := RedactToken("clone failed for ghs_secret123 repo", "ghs_secret123"); got != "clone failed for *** repo" {
		t.Errorf("redactToken did not scrub the token: %q", got)
	}
	if got := RedactToken("no token here", ""); got != "no token here" {
		t.Errorf("redactToken with empty token changed text: %q", got)
	}
}

func TestOwner(t *testing.T) {
	cases := map[string]string{
		"https://github.com/kontrolplane/konfig-state.git": "kontrolplane",
		"https://github.com/acme/repo":                     "acme",
		"http://github.com/foo/bar.git":                    "foo",
		"/konfig-state":                                    "",
		"git@github.com:acme/repo.git":                     "",
		"https://gitlab.com/acme/repo.git":                 "",
	}
	for repo, want := range cases {
		if got := Owner(repo); got != want {
			t.Errorf("Owner(%q) = %q, want %q", repo, got, want)
		}
	}
}

// TestInstallationForOwner resolves the app installation for an account from a
// stubbed /app/installations listing, case-insensitively, and errors when the
// account has none.
func TestInstallationForOwner(t *testing.T) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/app/installations" {
			t.Errorf("unexpected path %q", r.URL.Path)
		}
		_, _ = w.Write([]byte(`[{"id":11,"account":{"login":"other"}},{"id":42,"account":{"login":"kontrolplane"}}]`))
	}))
	defer server.Close()

	saved := API
	API = server.URL
	defer func() { API = saved }()

	app := New("123", string(pemBytes))

	id, err := app.InstallationForOwner(context.Background(), "KontrolPlane")
	if err != nil || id != 42 {
		t.Fatalf("InstallationForOwner = %d, %v; want 42, nil", id, err)
	}

	if _, err := app.InstallationForOwner(context.Background(), "nobody"); err == nil {
		t.Error("expected an error when the account has no installation")
	}
}

// TestRepoPath covers the urls that do and do not name a GitHub repository. An
// installation is a GitHub concept, so a url from another forge, or one with
// too many segments, has nothing it could legitimately be bound to.
func TestRepoPath(t *testing.T) {

	cases := map[string]string{
		"https://github.com/acme/config":           "acme/config",
		"https://github.com/acme/config.git":       "acme/config",
		"https://github.com/acme/config/":          "acme/config",
		"http://github.com/acme/config":            "acme/config",
		"git@github.com:acme/config.git":           "acme/config",
		"https://gitlab.com/acme/config":           "",
		"/srv/config":                              "",
		"https://github.com/acme":                  "",
		"https://github.com/acme/config/tree/main": "",
		"": "",
	}

	for repo, want := range cases {
		if got := RepoPath(repo); got != want {
			t.Errorf("RepoPath(%q) = %q, want %q", repo, got, want)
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
//
// GitHub answers 404 rather than 403 for a repository a credential cannot
// see, so a token cannot be used to enumerate private repos. The
// installation can read the repo the source points at: allowed, whoever
// else may also be using that installation. Somebody else's installation:
// it mints a token (the app is the same app), and that token cannot see
// this repository. A non-GitHub source cannot have a GitHub installation
// bound to it at all, and must be refused before any request is made.
func TestInstallationMustBeAbleToReadTheSourceRepository(t *testing.T) {

	var requested string
	github := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/access_tokens"):
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, `{"token":"ghs_test","expires_at":"2099-01-01T00:00:00Z"}`)
		case strings.HasPrefix(r.URL.Path, "/repos/"):
			requested = r.URL.Path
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

	previous := API
	API = github.URL
	defer func() { API = previous }()

	app := testApp(t)

	if err := app.InstallationCanRead(context.Background(), 42, "https://github.com/acme/config"); err != nil {
		t.Errorf("an installation with access to the repository was refused: %v", err)
	}
	if requested != "/repos/acme/config" {
		t.Errorf("checked %q rather than the source repository", requested)
	}

	err := app.InstallationCanRead(context.Background(), 43, "https://github.com/someone-else/private")
	if err == nil {
		t.Fatal("an installation with no access to the repository was accepted")
	}
	if !strings.Contains(err.Error(), "someone-else/private") {
		t.Errorf("the refusal does not name the repository: %v", err)
	}

	if err := app.InstallationCanRead(context.Background(), 42, "https://gitlab.com/acme/config"); err == nil {
		t.Error("an installation was bound to a repository on another forge")
	}
}

// Every call to GitHub is the tail of somebody's request, and when they give up
// it has to stop.
//
// The client's 30-second timeout bounds a hung api.github.com, but it is a
// ceiling on the request rather than an answer to the caller leaving: the
// operator whose browser navigated away from the install redirect, or the CI job
// that cancelled a plan, used to leave a socket and a goroutine held for the rest
// of that half minute - and on the plan path, the organisation's plan lock with
// them.
//
// The stub never answers, so a call that ignored its context would sit here until
// the client timeout and fail the test on the deadline rather than on the
// assertion. Every entry point that reaches the network is covered, because
// threading a context through three of four is the same bug.
func TestCallsStopWhenTheirCallerGivesUp(t *testing.T) {

	hang := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer hang.Close()

	previous := API
	API = hang.URL
	defer func() { API = previous }()

	calls := map[string]func(*App, context.Context) error{
		"InstallURL": func(app *App, ctx context.Context) error {
			_, err := app.InstallURL(ctx)
			return err
		},
		"InstallationToken": func(app *App, ctx context.Context) error {
			_, err := app.InstallationToken(ctx, 42)
			return err
		},
		"InstallationForOwner": func(app *App, ctx context.Context) error {
			_, err := app.InstallationForOwner(ctx, "acme")
			return err
		},
		"InstallationCanRead": func(app *App, ctx context.Context) error {
			return app.InstallationCanRead(ctx, 42, "https://github.com/acme/config")
		},
	}

	for name, call := range calls {
		t.Run(name, func(t *testing.T) {

			ctx, cancel := context.WithCancel(context.Background())
			go func() {
				time.Sleep(20 * time.Millisecond)
				cancel()
			}()
			defer cancel()

			done := make(chan error, 1)
			go func() { done <- call(testApp(t), ctx) }()

			select {
			case err := <-done:
				if !errors.Is(err, context.Canceled) {
					t.Errorf("%s returned %v, want a context cancellation", name, err)
				}
			case <-time.After(5 * time.Second):
				t.Fatalf("%s kept the request open after its caller gave up", name)
			}
		})
	}
}
