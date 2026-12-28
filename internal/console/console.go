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
	"encoding/json"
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
const (
	readHeaderTimeout = 10 * time.Second
	writeTimeout      = 1 * time.Minute
	idleTimeout       = 2 * time.Minute
)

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

	// The one setting a deployment must change was the only one it could not
	// change from the environment.
	//
	// config.js ships as an empty object, so the console falls back to
	// http://localhost:10720 - which means `docker run` on the published image
	// points every browser at the viewer's own machine. The only override was
	// bind-mounting a file into an image whose bundle is otherwise read-only.
	// PORT and CONSOLE_ROOT were already read from here; this is the one that
	// actually decides whether the console works.
	apiURL := strings.TrimRight(strings.TrimSpace(os.Getenv("CONSOLE_API_URL")), "/")
	if apiURL == "" {
		slog.Warn("CONSOLE_API_URL is unset, so the console will use whatever config.js is in the bundle "+
			"- which points at localhost unless something replaced it",
			slog.String("root", root))
	}

	slog.Info("serving the console",
		slog.String("root", root),
		slog.String("port", port),
		slog.String("api_url", apiURL))

	handler, bundle := newHandler(os.DirFS(root), apiURL)
	bundle.warm()

	server := &http.Server{
		Addr:              ":" + port,
		Handler:           secure(apiURL, handler),
		ReadHeaderTimeout: readHeaderTimeout,
		// The largest thing served is a few hundred kilobytes, so a minute is
		// generous even on a slow link. IdleTimeout matters more: it otherwise
		// inherits ReadTimeout, which is zero, so a keep-alive connection was
		// held open indefinitely for free.
		WriteTimeout: writeTimeout,
		IdleTimeout:  idleTimeout,
	}

	slog.Error("console stopped", slog.Any("error", server.ListenAndServe()))
	return 1
}

// Handler serves the console out of files. Taking an fs.FS rather than a path
// is what lets the tests describe a bundle instead of writing one to disk.
// apiURL, when non-empty, is served as config.js in place of the bundle's copy,
// so the deployment's controlplane URL is an environment variable like every
// other choice this binary makes. Empty keeps the file, which is what a mounted
// config.js and the vite dev server both still want.
func Handler(files fs.FS, apiURL string) http.Handler {
	handler, _ := newHandler(files, apiURL)
	return handler
}

// newHandler is Handler plus the in-memory bundle behind it, so Run can load
// the bundle before it starts listening.
func newHandler(files fs.FS, apiURL string) (http.Handler, *assets) {

	mux := http.NewServeMux()
	bundle := newAssets(files)

	// More specific than "GET /", so this wins the match when it is registered
	// and the file answers when it is not.
	if apiURL != "" {
		script := configScript(apiURL)
		mux.HandleFunc("GET /"+configFile, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			_, _ = w.Write(script)
		})
	}

	// Answered here rather than by a file, so a probe cannot be satisfied by a
	// bundle that happens to contain the right path.
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
	})

	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		name, info, found := resolve(files, r.URL.Path)
		if !found {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", cacheControl(name))
		// config.js stays on the streaming path: it is the file a deployment
		// mounts and rewrites, it is tiny and never cached by the browser, so
		// holding it in memory buys nothing and risks serving a stale one.
		if name != configFile && bundle.serve(w, r, name, info) {
			return
		}
		http.ServeFileFS(w, r, files, name)
	})

	return mux, bundle
}

// configScript renders the global the console reads its controlplane URL from.
//
// json.Marshal rather than concatenation: the value comes from a compose file
// or a helm chart, and a quote in it would otherwise close the string and make
// the rest of the URL executable in every visitor's browser.
func configScript(apiURL string) []byte {

	document, err := json.Marshal(struct {
		ApiUrl string `json:"apiUrl"`
	}{apiURL})
	if err != nil {
		// Unreachable for a string field, and panicking here would take a
		// console down over a config value, so fall back to the bundle's no-op.
		slog.Error("could not render config.js", slog.Any("error", err))
		return []byte("window.__KONFIG_CONFIG__ = {}\n")
	}

	return []byte("window.__KONFIG_CONFIG__ = " + string(document) + "\n")
}

// secure adds the headers a console holding a session cookie and rendering
// fleet data should carry.
//
// The first three are unconditional. The policy is not, because its connect-src
// is the controlplane's origin and this binary only knows that when the
// deployment said so - which is why this had to wait for CONSOLE_API_URL.
func secure(apiURL string, next http.Handler) http.Handler {

	policy := contentSecurityPolicy(apiURL)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := w.Header()
		header.Set("X-Content-Type-Options", "nosniff")
		// Console URLs carry agent, profile and orchestration ids.
		header.Set("Referrer-Policy", "no-referrer")
		header.Set("X-Frame-Options", "DENY")
		if policy != "" {
			header.Set("Content-Security-Policy", policy)
		}
		next.ServeHTTP(w, r)
	})
}

// contentSecurityPolicy returns a policy, or empty when there is no honest one
// to send.
//
// A policy with no connect-src falls through to default-src 'self', which
// blocks every request to a controlplane on another origin - so a console that
// was not told its API URL gets the other three headers and no policy, rather
// than a policy that white-screens it.
//
// The two 'unsafe-inline's are not laziness, and each was checked against the
// app: index.html applies the saved theme from a parse-time inline script, so
// 'self' alone would flash every light-theme user dark and then blank; and
// React writes style="" attributes throughout. data: in font-src is for the one
// face the built CSS inlines.
func contentSecurityPolicy(apiURL string) string {

	if apiURL == "" {
		return ""
	}

	return strings.Join([]string{
		"default-src 'self'",
		"script-src 'self' 'unsafe-inline'",
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data:",
		"font-src 'self' data:",
		"connect-src 'self' " + apiURL,
		"frame-ancestors 'none'",
		"base-uri 'self'",
		"form-action 'self'",
		"object-src 'none'",
	}, "; ")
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
//
// The stat is returned with the name because the in-memory bundle validates
// its copy against it; that makes this the only filesystem call a warm request
// makes.
func resolve(files fs.FS, requestPath string) (string, fs.FileInfo, bool) {

	name := strings.TrimPrefix(path.Clean("/"+requestPath), "/")
	if name != "" {
		info, err := fs.Stat(files, name)
		if err == nil && !info.IsDir() {
			return name, info, true
		}

		if err != nil && !errors.Is(err, fs.ErrNotExist) && !errors.Is(err, fs.ErrInvalid) {
			slog.Warn("could not stat a console file", slog.String("name", name), slog.Any("error", err))
		}

		if path.Ext(name) != "" {
			return "", nil, false
		}
	}

	info, err := fs.Stat(files, indexFile)
	if err != nil {
		// Run refuses to start without it, so this is a bundle removed from
		// under a running server, and a 404 says so more honestly than a 500.
		slog.Warn("could not stat the console document", slog.Any("error", err))
		return "", nil, false
	}

	return indexFile, info, true
}

// cacheControl decides how long a browser may keep a file. The two files a
// deployment replaces are never used without asking; the fingerprinted bundles
// are cached indefinitely; everything else - favicons, and anything added
// later - gets an hour, which is short enough to fix a mistake and long enough
// to be worth it.
//
// index.html is no-cache rather than no-store. Both make the browser ask on
// every navigation, so a new deployment's document is never missed; the
// difference is that no-cache lets it keep the old copy and ask with its ETag,
// and an unchanged document then costs a 304 instead of the whole file.
// config.js keeps no-store: when CONSOLE_API_URL is set it is synthesised and
// has no validator, and it is too small for a 304 to save anything.
func cacheControl(name string) string {

	switch {
	case name == indexFile:
		return "no-cache"
	case name == configFile:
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
