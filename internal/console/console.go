// Package console serves the built web console.
//
// It is a static file server with the three behaviours a single-page app needs
// from whatever fronts it, and nothing else: the router's routes have to resolve
// to the app's document, the per-deployment config must never be cached, and the
// fingerprinted bundles should be cached forever.
//
// This is deliberately not a general web server. The console is a directory of
// files with one entry point, and every line of configuration a real one would
// bring is a line that can disagree with the controlplane's own posture.
package console

import (
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path"
	"strings"
	"time"
)

const (
	defaultPort = "8080"
	defaultRoot = "./public"

	// indexFile is both the entry point and the fallback: a request for
	// /agents/web-01 is a route the console's router owns, not a file, and the
	// only way the browser can be told so is to hand it the document and let the
	// app resolve it.
	indexFile = "index.html"

	// configFile carries the controlplane URL for this deployment. It is
	// replaced by whatever runs the image, so a cached copy would point a
	// console at the controlplane of the deployment before it.
	configFile = "config.js"

	// assetPrefix is where vite writes the fingerprinted bundles. The name
	// changes whenever the content does, which is what makes an immutable
	// response safe.
	assetPrefix = "assets/"
)

// readHeaderTimeout bounds how long a connection may take to send its headers,
// so an idle or slow client cannot hold a goroutine open indefinitely.
const readHeaderTimeout = 10 * time.Second

// Run is the console binary's entry point, returning the process exit code.
//
// PORT and CONSOLE_ROOT match the controlplane's habit of reading the
// deployment's choices from the environment in one place.
func Run() int {

	slog.SetDefault(newLogger(os.Getenv("LOG_LEVEL")))

	port := os.Getenv("PORT")
	if port == "" {
		port = defaultPort
	}

	root := os.Getenv("CONSOLE_ROOT")
	if root == "" {
		root = defaultRoot
	}

	// Fail here rather than answer 404 for every request: an image built or
	// mounted without its bundle is a deployment error, and a console that
	// serves nothing looks identical to one that is merely still starting.
	if _, err := os.Stat(path.Join(root, indexFile)); err != nil {
		slog.Error("no console bundle to serve",
			slog.String("root", root),
			slog.String("expected", indexFile),
			slog.Any("error", err))
		return 1
	}

	slog.Info("serving the console", slog.String("root", root), slog.String("port", port))

	server := &http.Server{
		Addr:              ":" + port,
		Handler:           Handler(os.DirFS(root)),
		ReadHeaderTimeout: readHeaderTimeout,
	}

	slog.Error("console stopped", slog.Any("error", server.ListenAndServe()))
	return 1
}

// Handler serves the console out of files. Taking an fs.FS rather than a path
// is what lets the tests describe a bundle instead of writing one to disk.
func Handler(files fs.FS) http.Handler {

	mux := http.NewServeMux()

	// Answered here rather than by a file, so a probe cannot be satisfied by a
	// bundle that happens to contain the right path.
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
	})

	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		name, found := resolve(files, r.URL.Path)
		if !found {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", cacheControl(name))
		http.ServeFileFS(w, r, files, name)
	})

	return mux
}

// resolve maps a request path to the file that answers it, reporting false when
// the request should be a 404.
//
// The fallback to the app's document is what makes /agents/web-01 work: it is a
// route the console's router owns, not a file. But it applies only to paths that
// do not name a file. A missing /assets/index-abc123.js has to stay a 404,
// because answering it with html means the browser parses a document as
// javascript and reports a syntax error that says nothing about the real fault -
// which is the failure mode of every `try_files $uri /index.html` on the web.
//
// os.DirFS rejects a path that tries to leave the root, so an escape attempt
// fails the stat and is answered like anything else that is not there.
func resolve(files fs.FS, requestPath string) (string, bool) {

	name := strings.TrimPrefix(path.Clean("/"+requestPath), "/")
	if name == "" {
		return indexFile, true
	}

	info, err := fs.Stat(files, name)
	if err == nil && !info.IsDir() {
		return name, true
	}

	if err != nil && !errors.Is(err, fs.ErrNotExist) && !errors.Is(err, fs.ErrInvalid) {
		slog.Warn("could not stat a console file", slog.String("name", name), slog.Any("error", err))
	}

	if path.Ext(name) != "" {
		return "", false
	}

	return indexFile, true
}

// cacheControl decides how long a browser may keep a file. The two files a
// deployment replaces are never cached; the fingerprinted bundles are cached
// indefinitely; everything else - favicons, and anything added later - gets an
// hour, which is short enough to fix a mistake and long enough to be worth it.
func cacheControl(name string) string {

	switch {
	case name == indexFile, name == configFile:
		return "no-store"
	case strings.HasPrefix(name, assetPrefix):
		return "public, max-age=31536000, immutable"
	default:
		return "public, max-age=3600"
	}
}

// newLogger mirrors the controlplane's: json to stdout, level from the
// environment, info when it cannot be parsed.
func newLogger(level string) *slog.Logger {
	var parsedLevel slog.Level
	if err := parsedLevel.UnmarshalText([]byte(level)); err != nil {
		parsedLevel = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: parsedLevel}))
}
