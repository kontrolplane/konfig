package controlplane

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/golang-jwt/jwt/v5"
	"github.com/kontrolplane/konfig/pkg/variables"
)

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
	if got := redactToken("clone failed for ghs_secret123 repo", "ghs_secret123"); got != "clone failed for *** repo" {
		t.Errorf("redactToken did not scrub the token: %q", got)
	}
	if got := redactToken("no token here", ""); got != "no token here" {
		t.Errorf("redactToken with empty token changed text: %q", got)
	}
}

func TestGithubOwner(t *testing.T) {
	cases := map[string]string{
		"https://github.com/kontrolplane/konfig-state.git": "kontrolplane",
		"https://github.com/acme/repo":                     "acme",
		"http://github.com/foo/bar.git":                    "foo",
		"/konfig-state":                                    "",
		"git@github.com:acme/repo.git":                     "",
		"https://gitlab.com/acme/repo.git":                 "",
	}
	for repo, want := range cases {
		if got := githubOwner(repo); got != want {
			t.Errorf("githubOwner(%q) = %q, want %q", repo, got, want)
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

	saved := githubAPI
	githubAPI = server.URL
	defer func() { githubAPI = saved }()

	cp := &Controlplane{authConfig: variables.ServerServiceConfiguration{GithubAppId: "123", GithubAppPrivateKey: string(pemBytes)}}

	id, err := cp.installationForOwner("KontrolPlane") // case-insensitive match
	if err != nil || id != 42 {
		t.Fatalf("installationForOwner = %d, %v; want 42, nil", id, err)
	}

	if _, err := cp.installationForOwner("nobody"); err == nil {
		t.Error("expected an error when the account has no installation")
	}
}
