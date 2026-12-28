package console

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

// bundle is a console as vite writes one: an entry point, a per-deployment
// config, a fingerprinted asset and a static file that is neither.
func bundle() fstest.MapFS {
	return fstest.MapFS{
		"index.html":                 {Data: []byte("<!doctype html><div id=root>")},
		"config.js":                  {Data: []byte("window.__KONFIG_CONFIG__ = {}")},
		"assets/index-abc123.js":     {Data: []byte("console.log(1)")},
		"favicons/favicon-16x16.png": {Data: []byte("png")},
	}
}

func get(t *testing.T, path string) *http.Response {
	t.Helper()
	recorder := httptest.NewRecorder()
	Handler(bundle(), "").ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
	return recorder.Result()
}

func TestHealthzIsAnsweredByTheServer(t *testing.T) {
	response := get(t, "/healthz")
	if response.StatusCode != http.StatusOK {
		t.Fatalf("got %d, want 200", response.StatusCode)
	}
}

// The point of the fallback: these are routes the console's router owns, and
// there is no file behind any of them.
func TestClientRoutesAreServedTheDocument(t *testing.T) {
	for _, path := range []string{"/", "/agents", "/agents/web-01", "/profiles/base/edit"} {
		response := get(t, path)
		if response.StatusCode != http.StatusOK {
			t.Fatalf("%s: got %d, want 200", path, response.StatusCode)
		}
		// Revalidated on every navigation, never used blind.
		if got := response.Header.Get("Cache-Control"); got != "no-cache" {
			t.Fatalf("%s: cache-control %q, want no-cache", path, got)
		}
	}
}

func TestFilesAreServedWithTheirOwnCachePolicy(t *testing.T) {
	cases := map[string]string{
		"/config.js":                  "no-store",
		"/assets/index-abc123.js":     "public, max-age=31536000, immutable",
		"/favicons/favicon-16x16.png": "public, max-age=3600",
	}
	for path, want := range cases {
		response := get(t, path)
		if response.StatusCode != http.StatusOK {
			t.Fatalf("%s: got %d, want 200", path, response.StatusCode)
		}
		if got := response.Header.Get("Cache-Control"); got != want {
			t.Fatalf("%s: cache-control %q, want %q", path, got, want)
		}
	}
}

// A missing asset must not be answered with the document: the browser would
// parse html as javascript and report something unrelated to the real fault.
func TestAMissingAssetIsNotTheDocument(t *testing.T) {
	response := get(t, "/assets/index-gone.js")
	if response.StatusCode != http.StatusNotFound {
		t.Fatalf("got %d, want 404", response.StatusCode)
	}
}

// Escaping the root has to fail closed. It resolves to the document rather than
// to whatever sits outside, and never reads a file the bundle does not contain.
func TestTraversalDoesNotEscapeTheBundle(t *testing.T) {
	for _, path := range []string{"/../console.go", "/..%2f..%2fetc/passwd", "//etc/passwd"} {
		response := get(t, path)
		if response.StatusCode == http.StatusOK && response.Header.Get("Cache-Control") != "no-cache" {
			t.Fatalf("%s: served something other than the document", path)
		}
	}
}

func TestResolveFallsBackForDirectories(t *testing.T) {
	got, _, found := resolve(bundle(), "/assets")
	if !found || got != indexFile {
		t.Fatalf("got %q (found=%v), want %q", got, found, indexFile)
	}
}

// The published image pointed every browser at the viewer's own machine.
//
// config.js ships as an empty object, the client falls back to
// http://localhost:10720, and the only override was bind-mounting a file into
// an image whose bundle is otherwise read-only. PORT and CONSOLE_ROOT were
// already environment variables; the one that decides whether the console can
// reach anything was not.
func TestConfigJsComesFromTheEnvironmentWhenItIsSet(t *testing.T) {

	recorder := httptest.NewRecorder()
	Handler(bundle(), "https://konfig.example.com").
		ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/config.js", nil))

	body := recorder.Body.String()

	if !strings.Contains(body, `"apiUrl":"https://konfig.example.com"`) {
		t.Errorf("config.js does not carry the configured url:\n%s", body)
	}
	if !strings.Contains(body, "window.__KONFIG_CONFIG__") {
		t.Errorf("config.js does not set the global the client reads:\n%s", body)
	}
	if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("config.js is cacheable (%q), so a console would keep the previous deployment's controlplane", got)
	}
}

// Unset keeps the bundle's file, which is what a mounted config.js and the vite
// dev server both still want.
func TestConfigJsFallsBackToTheBundle(t *testing.T) {

	recorder := httptest.NewRecorder()
	Handler(bundle(), "").
		ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/config.js", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("the bundle's config.js was not served: %d", recorder.Code)
	}
	if strings.Contains(recorder.Body.String(), "apiUrl") {
		t.Errorf("an unset CONSOLE_API_URL still synthesised a config:\n%s", recorder.Body.String())
	}
}

// The URL reaches a script tag every visitor executes, so it is rendered as
// JSON rather than concatenated: a quote in a helm value would otherwise close
// the string and make the rest of it executable.
func TestAQuoteInTheApiUrlCannotEscapeTheString(t *testing.T) {

	body := string(configScript(`https://x.example.com";alert(1);//`))

	// An unescaped quote would close the literal; the escaped form keeps it
	// inside, so the check is on the escape rather than on the substring.
	if strings.Contains(body, `\";alert`) == false {
		t.Errorf("the quote was not escaped:\n%s", body)
	}
	var parsed struct {
		ApiUrl string `json:"apiUrl"`
	}
	document := strings.TrimSpace(strings.TrimPrefix(body, "window.__KONFIG_CONFIG__ = "))
	if err := json.Unmarshal([]byte(document), &parsed); err != nil {
		t.Fatalf("config.js is not a valid assignment: %v\n%s", err, body)
	}
}

// A console that was not told its API URL gets the unconditional headers and no
// policy: a CSP with no connect-src falls through to default-src 'self', which
// blocks every request to a controlplane on another origin and white-screens
// the app.
func TestTheContentSecurityPolicyWaitsForAnApiUrl(t *testing.T) {

	if got := contentSecurityPolicy(""); got != "" {
		t.Errorf("a policy was sent with no controlplane origin in it: %q", got)
	}

	policy := contentSecurityPolicy("https://konfig.example.com")
	for _, directive := range []string{
		"connect-src 'self' https://konfig.example.com",
		"frame-ancestors 'none'",
		// index.html applies the saved theme from a parse-time inline script.
		"script-src 'self' 'unsafe-inline'",
	} {
		if !strings.Contains(policy, directive) {
			t.Errorf("the policy is missing %q:\n%s", directive, policy)
		}
	}
}

func TestTheUnconditionalHeadersAreAlwaysSent(t *testing.T) {

	recorder := httptest.NewRecorder()
	secure("", Handler(bundle(), "")).
		ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/", nil))

	for header, want := range map[string]string{
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy":        "no-referrer",
		"X-Frame-Options":        "DENY",
	} {
		if got := recorder.Header().Get(header); got != want {
			t.Errorf("%s = %q, want %q", header, got, want)
		}
	}
}
