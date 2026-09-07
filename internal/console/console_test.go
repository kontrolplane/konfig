package console

import (
	"net/http"
	"net/http/httptest"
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
	Handler(bundle()).ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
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
		if got := response.Header.Get("Cache-Control"); got != "no-store" {
			t.Fatalf("%s: cache-control %q, want no-store", path, got)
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
		if response.StatusCode == http.StatusOK && response.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: served something other than the document", path)
		}
	}
}

func TestResolveFallsBackForDirectories(t *testing.T) {
	got, found := resolve(bundle(), "/assets")
	if !found || got != indexFile {
		t.Fatalf("got %q (found=%v), want %q", got, found, indexFile)
	}
}
