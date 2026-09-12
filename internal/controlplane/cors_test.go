package controlplane

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// CORS used to echo whatever Origin it was sent, alongside
// Access-Control-Allow-Credentials, which names every website on the internet as
// a trusted caller for authenticated requests.
func TestCORSOnlyAnswersConfiguredOrigins(t *testing.T) {

	handler := corsMiddleware([]string{"https://konfig.example.com"})(
		http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))

	t.Run("the console's origin is allowed", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/agents", nil)
		request.Header.Set("Origin", "https://konfig.example.com")

		handler.ServeHTTP(recorder, request)

		if got := recorder.Header().Get("Access-Control-Allow-Origin"); got != "https://konfig.example.com" {
			t.Errorf("Allow-Origin = %q, want the configured console origin", got)
		}
		if got := recorder.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
			t.Errorf("Allow-Credentials = %q: cookie auth needs it", got)
		}
		if got := recorder.Header().Get("Vary"); got != "Origin" {
			t.Errorf("Vary = %q, want Origin so a cache cannot serve one origin's response to another", got)
		}
	})

	t.Run("any other origin gets nothing", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/agents", nil)
		request.Header.Set("Origin", "https://attacker.example")

		handler.ServeHTTP(recorder, request)

		if got := recorder.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Errorf("Allow-Origin = %q for an unknown origin: the browser would let it read authenticated responses", got)
		}
		if got := recorder.Header().Get("Access-Control-Allow-Credentials"); got != "" {
			t.Errorf("Allow-Credentials = %q for an unknown origin", got)
		}
	})

	// curl, the cli and the agents send no Origin. CORS does not apply to them
	// and they must not start needing a header to be listed.
	t.Run("a caller with no origin is unaffected", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/agents", nil)

		handler.ServeHTTP(recorder, request)

		if recorder.Code != http.StatusOK {
			t.Errorf("status = %d, want the request served normally", recorder.Code)
		}
	})

	// A trailing slash on FRONTEND_URL is the kind of thing a deployment gets
	// wrong once, and it must not silently lock the console out.
	t.Run("a trailing slash still matches", func(t *testing.T) {
		lenient := corsMiddleware([]string{"https://konfig.example.com/"})(
			http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))

		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/agents", nil)
		request.Header.Set("Origin", "https://konfig.example.com")

		lenient.ServeHTTP(recorder, request)

		if got := recorder.Header().Get("Access-Control-Allow-Origin"); got == "" {
			t.Error("a FRONTEND_URL with a trailing slash locked the console out of its own api")
		}
	})
}
