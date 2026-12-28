package console

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

// big is text that gzip shrinks a lot, long enough to clear minCompressSize.
var big = []byte(strings.Repeat("export const fleet = 'web-01';\n", 200))

func compressibleBundle() fstest.MapFS {
	files := bundle()
	files["index.html"] = &fstest.MapFile{Data: append([]byte("<!doctype html>"), big...)}
	files["assets/index-abc123.js"] = &fstest.MapFile{Data: big}
	files["favicons/apple.png"] = &fstest.MapFile{Data: bytes.Repeat([]byte{0x89, 'P', 'N', 'G'}, 400)}
	return files
}

func request(t *testing.T, handler http.Handler, method, path string, header map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, nil)
	for key, value := range header {
		req.Header.Set(key, value)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, req)
	return recorder
}

func TestTextIsServedGzippedToClientsThatAskForIt(t *testing.T) {

	handler := Handler(compressibleBundle(), "")
	response := request(t, handler, http.MethodGet, "/assets/index-abc123.js", map[string]string{"Accept-Encoding": "br, gzip, deflate"})

	if response.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", response.Code)
	}
	if got := response.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("content-encoding %q, want gzip", got)
	}
	if got := response.Header().Get("Vary"); got != "Accept-Encoding" {
		t.Errorf("vary %q, want Accept-Encoding", got)
	}
	if got := response.Header().Get("Content-Type"); !strings.HasPrefix(got, "text/javascript") {
		t.Errorf("content-type %q, want the javascript type rather than a sniff of gzip bytes", got)
	}
	// Known up front, so the response is not chunked.
	if got := response.Header().Get("Content-Length"); got != strconv.Itoa(response.Body.Len()) {
		t.Errorf("content-length %q, body is %d bytes", got, response.Body.Len())
	}
	if response.Body.Len() >= len(big) {
		t.Errorf("the gzipped body (%d) is not smaller than the file (%d)", response.Body.Len(), len(big))
	}

	reader, err := gzip.NewReader(response.Body)
	if err != nil {
		t.Fatalf("the body is not gzip: %v", err)
	}
	decoded, err := io.ReadAll(reader)
	if err != nil {
		t.Fatalf("the body does not inflate: %v", err)
	}
	if !bytes.Equal(decoded, big) {
		t.Errorf("the body does not inflate to the file")
	}
}

func TestClientsThatDoNotAskForGzipGetTheFile(t *testing.T) {

	handler := Handler(compressibleBundle(), "")
	for _, acceptEncoding := range []string{"", "identity", "gzip;q=0", "br", "*;q=0", "gzip;q=0, *"} {
		response := request(t, handler, http.MethodGet, "/assets/index-abc123.js", map[string]string{"Accept-Encoding": acceptEncoding})
		if got := response.Header().Get("Content-Encoding"); got != "" {
			t.Errorf("%q: content-encoding %q, want none", acceptEncoding, got)
		}
		if !bytes.Equal(response.Body.Bytes(), big) {
			t.Errorf("%q: the body is not the file", acceptEncoding)
		}
		// Still varies: a shared cache must not hand this to a gzip client.
		if got := response.Header().Get("Vary"); got != "Accept-Encoding" {
			t.Errorf("%q: vary %q, want Accept-Encoding", acceptEncoding, got)
		}
	}
}

func TestAlreadyCompressedAndTinyFilesAreNotGzipped(t *testing.T) {

	handler := Handler(compressibleBundle(), "")
	for _, path := range []string{"/favicons/apple.png", "/favicons/favicon-16x16.png"} {
		response := request(t, handler, http.MethodGet, path, map[string]string{"Accept-Encoding": "gzip"})
		if response.Code != http.StatusOK {
			t.Fatalf("%s: got %d, want 200", path, response.Code)
		}
		if got := response.Header().Get("Content-Encoding"); got != "" {
			t.Errorf("%s: content-encoding %q, want none", path, got)
		}
		if got := response.Header().Get("Vary"); got != "" {
			t.Errorf("%s: vary %q, want none for a file with one representation", path, got)
		}
	}
}

// The reason index.html moved from no-store to no-cache: the browser keeps it
// and asks, and an unchanged document costs a 304 rather than the file.
func TestTheDocumentRevalidatesWithItsETag(t *testing.T) {

	handler := Handler(compressibleBundle(), "")

	for _, acceptEncoding := range []string{"", "gzip"} {
		first := request(t, handler, http.MethodGet, "/agents/web-01", map[string]string{"Accept-Encoding": acceptEncoding})
		etag := first.Header().Get("ETag")
		if etag == "" {
			t.Fatalf("%q: the document has no ETag", acceptEncoding)
		}

		again := request(t, handler, http.MethodGet, "/profiles/base", map[string]string{
			"Accept-Encoding": acceptEncoding,
			"If-None-Match":   etag,
		})
		if again.Code != http.StatusNotModified {
			t.Fatalf("%q: revalidation got %d, want 304", acceptEncoding, again.Code)
		}
		if again.Body.Len() != 0 {
			t.Errorf("%q: a 304 carried a body", acceptEncoding)
		}
		if got := again.Header().Get("Content-Encoding"); got != "" {
			t.Errorf("%q: a 304 carried content-encoding %q", acceptEncoding, got)
		}
	}
}

// A strong ETag names exact bytes, so the gzip and identity representations
// cannot share one, and a client switching encodings must not get a 304 for
// bytes it does not hold.
func TestEachRepresentationHasItsOwnETag(t *testing.T) {

	handler := Handler(compressibleBundle(), "")

	identity := request(t, handler, http.MethodGet, "/", nil).Header().Get("ETag")
	gzipped := request(t, handler, http.MethodGet, "/", map[string]string{"Accept-Encoding": "gzip"}).Header().Get("ETag")

	if identity == "" || gzipped == "" || identity == gzipped {
		t.Fatalf("identity %q and gzip %q must both be set and differ", identity, gzipped)
	}

	response := request(t, handler, http.MethodGet, "/", map[string]string{"Accept-Encoding": "gzip", "If-None-Match": identity})
	if response.Code != http.StatusOK {
		t.Errorf("a gzip client holding the identity bytes got %d, want 200", response.Code)
	}
}

// Replicas built from one bundle have to agree, or a load balancer moving a
// client between them turns every revalidation into a full download.
func TestETagsDependOnContentAlone(t *testing.T) {

	a := compressibleBundle()
	b := compressibleBundle()
	b["index.html"].ModTime = time.Unix(1_700_000_000, 0)

	first := request(t, Handler(a, ""), http.MethodGet, "/", nil).Header().Get("ETag")
	second := request(t, Handler(b, ""), http.MethodGet, "/", nil).Header().Get("ETag")
	if first != second {
		t.Errorf("the same document has two ETags: %q and %q", first, second)
	}
}

// A file replaced under a mounted CONSOLE_ROOT is noticed on its next request
// rather than after a restart.
func TestAChangedFileIsReloaded(t *testing.T) {

	files := compressibleBundle()
	handler := Handler(files, "")

	before := request(t, handler, http.MethodGet, "/", nil)

	files["index.html"] = &fstest.MapFile{Data: []byte("<!doctype html><p>new deployment"), ModTime: time.Unix(1_800_000_000, 0)}

	after := request(t, handler, http.MethodGet, "/", map[string]string{"If-None-Match": before.Header().Get("ETag")})
	if after.Code != http.StatusOK {
		t.Fatalf("got %d, want the new document", after.Code)
	}
	if !strings.Contains(after.Body.String(), "new deployment") {
		t.Errorf("the old document was served after it changed:\n%s", after.Body.String())
	}
}

func TestHeadAndRangeStillWork(t *testing.T) {

	handler := Handler(compressibleBundle(), "")

	head := request(t, handler, http.MethodHead, "/assets/index-abc123.js", nil)
	if head.Code != http.StatusOK || head.Body.Len() != 0 {
		t.Errorf("HEAD got %d with %d bytes, want 200 and none", head.Code, head.Body.Len())
	}
	if got := head.Header().Get("Content-Length"); got != strconv.Itoa(len(big)) {
		t.Errorf("HEAD content-length %q, want %d", got, len(big))
	}

	partial := request(t, handler, http.MethodGet, "/assets/index-abc123.js", map[string]string{"Range": "bytes=0-5"})
	if partial.Code != http.StatusPartialContent || partial.Body.String() != string(big[:6]) {
		t.Errorf("range got %d %q, want 206 %q", partial.Code, partial.Body.String(), big[:6])
	}
}

// The bundle's config.js is the file a deployment mounts and rewrites, so it is
// read from disk every time rather than held.
func TestTheBundlesConfigIsNeverHeld(t *testing.T) {

	files := compressibleBundle()
	handler, bundle := newHandler(files, "")
	bundle.warm()

	if _, held := bundle.entries[configFile]; held {
		t.Fatalf("config.js was loaded into memory")
	}

	files[configFile] = &fstest.MapFile{Data: []byte("window.__KONFIG_CONFIG__ = {\"apiUrl\":\"x\"}")}
	response := request(t, handler, http.MethodGet, "/config.js", nil)
	if !strings.Contains(response.Body.String(), "apiUrl") {
		t.Errorf("a rewritten config.js was not served:\n%s", response.Body.String())
	}
}

func TestWarmLoadsTheBundle(t *testing.T) {

	_, bundle := newHandler(compressibleBundle(), "")
	bundle.warm()

	for _, name := range []string{"index.html", "assets/index-abc123.js", "favicons/apple.png"} {
		if _, held := bundle.entries[name]; !held {
			t.Errorf("%s was not loaded", name)
		}
	}
	if bundle.entries["assets/index-abc123.js"].gz == nil {
		t.Errorf("the javascript chunk was not compressed ahead of time")
	}
}

func TestAcceptsGzip(t *testing.T) {
	cases := map[string]bool{
		"":                      false,
		"gzip":                  true,
		"GZIP":                  true,
		"x-gzip":                true,
		"gzip, deflate, br":     true,
		"br;q=1.0, gzip;q=0.8":  true,
		"gzip;q=0":              false,
		"gzip;q=0.000":          false,
		"gzip; q=0":             false,
		"*":                     true,
		"*;q=0":                 false,
		"gzip;q=0, *":           false,
		"identity":              false,
		"deflate, br, zstd":     false,
		"gzip;q=nonsense":       false,
		"identity;q=1, *;q=0.5": true,
	}
	for header, want := range cases {
		if got := acceptsGzip([]string{header}); got != want {
			t.Errorf("%q: got %v, want %v", header, got, want)
		}
	}
	if !acceptsGzip([]string{"br", "gzip"}) {
		t.Errorf("gzip on a second Accept-Encoding line was missed")
	}
}
