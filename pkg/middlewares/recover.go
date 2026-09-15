package middlewares

import (
	"net/http"
	"strings"

	"github.com/kontrolplane/konfig/pkg/panics"
)

// Recover turns a panicking handler into a 500.
//
// net/http already stops a handler panic from ending the process: it recovers on
// the connection goroutine, logs the stack, and closes the connection. What it
// does not do is answer the request, so the client sees a dropped connection
// rather than a status, and nothing above the handler ever learns a request
// failed - which is why a panicking handler was recorded as a 200. The status
// recorder starts at zero and instrument reads zero as "the handler returned
// without writing, so net/http sent 200", and that reading is right for every
// case except this one.
//
// Writing the 500 here fixes both halves at once: the caller gets a status it
// can act on, and the recorder sees a real status, so a handler that panics on
// every request shows up in the metrics as the outage it is instead of as
// healthy traffic.
//
// It sits inside instrument and outside the router, so the response it writes is
// measured and labelled like any other.
func Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			// Guard logs the panic and the stack; this adds the request that
			// caused it, which is the part that makes it reproducible.
			//
			// The first path segment, not the whole path. Two reasons, and the
			// first is a leak: the git-source webhook is registered at
			// /git-source/webhook/{secret}, and that secret is a capability - it
			// is what lets an outside caller trigger a sync. A panic anywhere in
			// that handler wrote it to the log at error. The second is
			// cardinality: every other Guard label in the codebase is a static
			// string, so raw paths carrying ids make this field unboundedly wide
			// for anything faceting on it. The stack in the line below says which
			// handler; the segment says which surface.
			defer panics.Guard(r.Method + " " + firstPathSegment(r.URL.Path))

			recovered := recover()
			if recovered == nil {
				return
			}

			// Best effort. A panic after the handler already wrote a header
			// cannot be turned into a 500 - net/http ignores the second
			// WriteHeader and logs it - but the response is already broken at
			// that point and the log line is what matters.
			http.Error(w, "internal server error", http.StatusInternalServerError)

			// Re-panic so the deferred Guard above sees it. Cheaper than
			// duplicating the logging, and it keeps one place deciding what a
			// recovered panic gets written down as.
			panic(recovered)
		}()

		next.ServeHTTP(w, r)
	})
}

// firstPathSegment is "/git-source" for "/git-source/webhook/abc123".
//
// See the call site for why the rest is dropped.
func firstPathSegment(path string) string {

	trimmed := strings.TrimPrefix(path, "/")
	if slash := strings.IndexByte(trimmed, '/'); slash >= 0 {
		trimmed = trimmed[:slash]
	}
	return "/" + trimmed
}
