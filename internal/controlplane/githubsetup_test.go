package controlplane

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// What is tested here is the install/setup HTTP flow: the nonce that binds a
// callback to the browser that started it, and the redirect that carries it.
// The app credential itself - jwts, installation tokens, whether an installation
// can read a repository - is internal/controlplane/githubapp's, and is tested
// there.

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
	if !cp.githubApp.Configured() {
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
