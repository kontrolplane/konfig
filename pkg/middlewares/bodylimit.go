package middlewares

import "net/http"

// MaxRequestBody is the ceiling on a request body.
//
// Every write endpoint read its body unbounded. applyConfig did a bare
// io.ReadAll of an HCL document and then parsed it; createTask and /run decoded
// an arbitrary map that was then stored *and* published to NATS. Only the file
// upload had a limit, and it had one because somebody thought about that one
// endpoint rather than because anything enforced it.
//
// Sized above the largest legitimate body - the 10 MB artifact upload - so this
// is a backstop rather than the working limit. An endpoint that needs a tighter
// bound still sets its own; what this stops is an endpoint having none at all,
// which is the state every one of them except the upload was in.
const MaxRequestBody = 12 << 20

// LimitBody caps how much of a request body a handler can read.
//
// http.MaxBytesReader rather than io.LimitReader, deliberately: LimitReader
// reports a truncated body as a clean end of input, so an oversized upload would
// be silently stored as its first N bytes. MaxBytesReader makes the read fail,
// and tells the server to close the connection rather than go on reading a body
// nobody wants.
//
// GET and HEAD are left alone - there is nothing to limit, and wrapping
// http.NoBody buys nothing.
func LimitBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body != nil && r.Body != http.NoBody {
			r.Body = http.MaxBytesReader(w, r.Body, MaxRequestBody)
		}
		next.ServeHTTP(w, r)
	})
}
