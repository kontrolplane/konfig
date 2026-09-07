package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// issueToken is unexported but it is where the session actually lives: every
// login path mints one, the middleware reads user_id back out of it to decide
// who the caller is, and the console reads the name and role out of the same
// token to render the account menu. A claim dropped or renamed here is an
// authorisation change, so the set is pinned rather than sampled.
func TestIssueTokenCarriesTheClaimsTheMiddlewareReads(t *testing.T) {

	cfg := variables.ServerServiceConfiguration{JwtSigningToken: "signing-secret", JwtTokenExpiry: 72}

	token, err := issueToken(cfg, "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222", "person@example.com", "Ada", "Lovelace", "owner")
	if err != nil {
		t.Fatal(err)
	}

	parsed, err := jwt.Parse(token, func(*jwt.Token) (any, error) { return []byte("signing-secret"), nil })
	if err != nil {
		t.Fatalf("the token the middleware will be handed does not parse: %v", err)
	}
	claims, ok := parsed.Claims.(jwt.MapClaims)
	if !ok {
		t.Fatal("claims are not a map")
	}

	want := map[string]string{
		"user_id":         "11111111-1111-1111-1111-111111111111",
		"organisation_id": "22222222-2222-2222-2222-222222222222",
		"email":           "person@example.com",
		"first_name":      "Ada",
		"last_name":       "Lovelace",
		"role":            "owner",
	}
	for claim, expected := range want {
		if got, _ := claims[claim].(string); got != expected {
			t.Errorf("claim %q = %q, want %q", claim, got, expected)
		}
	}

	// The middleware only trusts an HMAC signature, so anything else here would
	// be rejected on the very next request the browser makes.
	if method := parsed.Method.Alg(); method != "HS256" {
		t.Errorf("signing method = %q, want HS256", method)
	}
}

// The expiry is configured in hours, and the middleware refuses a token whose
// exp has passed. Getting the unit wrong here logs the whole fleet out (or,
// worse, never logs anyone out), and neither shows up until the deploy is live.
func TestIssueTokenExpiryFollowsTheConfiguredHours(t *testing.T) {

	cfg := variables.ServerServiceConfiguration{JwtSigningToken: "secret", JwtTokenExpiry: 2}

	before := time.Now()
	token, err := issueToken(cfg, "user", "org", "person@example.com", "", "", "member")
	if err != nil {
		t.Fatal(err)
	}

	parsed, err := jwt.Parse(token, func(*jwt.Token) (any, error) { return []byte("secret"), nil })
	if err != nil {
		t.Fatal(err)
	}
	claims := parsed.Claims.(jwt.MapClaims)

	exp, ok := claims["exp"].(float64)
	if !ok {
		t.Fatal("the token has no exp; the middleware would never expire it")
	}
	expiry := time.Unix(int64(exp), 0)

	lower := before.Add(2 * time.Hour).Add(-time.Minute)
	upper := time.Now().Add(2 * time.Hour).Add(time.Minute)
	if expiry.Before(lower) || expiry.After(upper) {
		t.Errorf("exp = %v, want roughly two hours out (between %v and %v)", expiry, lower, upper)
	}

	if _, ok := claims["iat"].(float64); !ok {
		t.Error("the token has no iat")
	}
}

// A token minted under one signing secret must not validate under another: this
// is the whole of the session's integrity. Rotating JWT_SIGNING_TOKEN is also
// the documented way to invalidate every outstanding session, and that only
// works if the old ones stop parsing.
func TestIssueTokenIsRejectedUnderADifferentSecret(t *testing.T) {

	token, err := issueToken(variables.ServerServiceConfiguration{JwtSigningToken: "original", JwtTokenExpiry: 1}, "user", "org", "person@example.com", "", "", "member")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := jwt.Parse(token, func(*jwt.Token) (any, error) { return []byte("rotated"), nil }); err == nil {
		t.Error("a token signed with the old secret still validates under a new one")
	}
}

// The token the login handlers mint has to be one the authentication middleware
// accepts end to end, not merely one that parses: the two sides are written in
// different packages and only meet at runtime, on the request after a login.
func TestIssueTokenIsAcceptedByTheAuthenticationMiddleware(t *testing.T) {

	cfg := variables.ServerServiceConfiguration{JwtSigningToken: "shared-secret", JwtTokenExpiry: 1}
	userId := "33333333-3333-3333-3333-333333333333"

	token, err := issueToken(cfg, userId, "44444444-4444-4444-4444-444444444444", "person@example.com", "Ada", "Lovelace", "admin")
	if err != nil {
		t.Fatal(err)
	}

	var seen string
	guarded := middlewares.AuthenticationMiddleware(cfg)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = middlewares.GetUserIdentifier(r.Context()).String()
		w.WriteHeader(http.StatusOK)
	}))

	request := httptest.NewRequest(http.MethodGet, "/user", nil)
	request.AddCookie(&http.Cookie{Name: "Authorization", Value: token})
	recorder := httptest.NewRecorder()

	guarded.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want the freshly minted token to be accepted", recorder.Code)
	}
	if seen != userId {
		t.Errorf("the middleware resolved user %q, want %q", seen, userId)
	}
}

// Logging out is the only server-side half of ending a session, and it works by
// overwriting the cookie the middleware reads. An expiry that is not in the past
// or a MaxAge the browser ignores leaves the session live in the tab that just
// asked to end it.
func TestLogoutExpiresTheAuthorizationCookie(t *testing.T) {

	recorder := httptest.NewRecorder()

	Logout()(recorder, httptest.NewRequest(http.MethodPost, "/authentication/logout", nil))

	if recorder.Code != http.StatusOK {
		t.Errorf("status = %d, want 200", recorder.Code)
	}

	var authorization *http.Cookie
	for _, cookie := range recorder.Result().Cookies() {
		if cookie.Name == "Authorization" {
			authorization = cookie
		}
	}
	if authorization == nil {
		t.Fatal("logout did not touch the Authorization cookie, so the session survives it")
	}
	if authorization.Value != "" {
		t.Errorf("cookie value = %q, want it cleared", authorization.Value)
	}
	if authorization.MaxAge >= 0 {
		t.Errorf("MaxAge = %d, want a negative value so the browser drops it", authorization.MaxAge)
	}
	if !authorization.Expires.Before(time.Now()) {
		t.Errorf("Expires = %v, want a time in the past", authorization.Expires)
	}
	if authorization.Path != "/" {
		t.Errorf("Path = %q, want / so it overwrites the cookie the login set", authorization.Path)
	}

	var body map[string]string
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("body is not json: %v", err)
	}
	if body["status"] != "success" {
		t.Errorf("body = %v, want the success envelope the console waits on", body)
	}
}
