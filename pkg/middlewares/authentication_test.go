package middlewares

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/variables"
)

const testSigningToken = "test-signing-token"

// mintToken signs a valid HS256 token carrying the given user id.
func mintToken(t *testing.T, userId uuid.UUID) string {

	t.Helper()

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"user_id":         userId.String(),
		"organisation_id": uuid.New().String(),
		"email":           "user@example.com",
		"exp":             time.Now().Add(time.Hour).Unix(),
		"iat":             time.Now().Unix(),
	})

	signed, err := token.SignedString([]byte(testSigningToken))
	if err != nil {
		t.Fatalf("signing token: %v", err)
	}

	return signed
}

func TestAuthenticationMiddleware(t *testing.T) {

	cfg := variables.ServerServiceConfiguration{JwtSigningToken: testSigningToken}
	middleware := AuthenticationMiddleware(cfg)

	t.Run("rejects request without authorization cookie", func(t *testing.T) {

		nextCalled := false
		next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			nextCalled = true
		})

		request := httptest.NewRequest(http.MethodGet, "/user", nil)
		recorder := httptest.NewRecorder()

		middleware(next).ServeHTTP(recorder, request)

		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401, got %d", recorder.Code)
		}
		if nextCalled {
			t.Fatal("next handler should not be called")
		}
	})

	t.Run("rejects request with garbage token", func(t *testing.T) {

		nextCalled := false
		next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			nextCalled = true
		})

		request := httptest.NewRequest(http.MethodGet, "/user", nil)
		request.AddCookie(&http.Cookie{Name: "Authorization", Value: "not-a-valid-token"})
		recorder := httptest.NewRecorder()

		middleware(next).ServeHTTP(recorder, request)

		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401, got %d", recorder.Code)
		}
		if nextCalled {
			t.Fatal("next handler should not be called")
		}
	})

	t.Run("passes request with a valid token and injects the user id", func(t *testing.T) {

		expectedUserId := uuid.New()

		var seenUserId uuid.UUID
		nextCalled := false
		next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			nextCalled = true
			seenUserId = GetUserIdentifier(r.Context())
		})

		request := httptest.NewRequest(http.MethodGet, "/user", nil)
		request.AddCookie(&http.Cookie{Name: "Authorization", Value: mintToken(t, expectedUserId)})
		recorder := httptest.NewRecorder()

		middleware(next).ServeHTTP(recorder, request)

		if !nextCalled {
			t.Fatal("next handler should be called")
		}
		if seenUserId != expectedUserId {
			t.Fatalf("expected user id %s, got %s", expectedUserId, seenUserId)
		}
	})
}

// The boundary cases the middleware has to refuse. Each one is a way a session
// could be forged or outlive its welcome, and each is the kind of hole that is
// invisible until somebody goes looking - which is why they are pinned here
// rather than trusted to the happy path above.
// alg=none is the classic JWT forgery, and the parser is pinned to HMAC, so an
// unsigned token must not parse however well-formed its claims are. An empty
// signing key is refused at startup by checkAuthConfig, but a token signed with
// one must not validate here either. A claim of the wrong type must be refused
// rather than coerced: a numeric organisation_id that read as "0" would be a
// tenant boundary decided by a type assertion.
func TestAuthenticationRefusesTheBoundaryCases(t *testing.T) {

	cfg := variables.ServerServiceConfiguration{JwtSigningToken: testSigningToken}

	claims := func(overrides map[string]any) jwt.MapClaims {
		base := jwt.MapClaims{
			"user_id":         uuid.New().String(),
			"organisation_id": uuid.New().String(),
			"email":           "user@example.com",
			"exp":             time.Now().Add(time.Hour).Unix(),
			"iat":             time.Now().Unix(),
		}
		for key, value := range overrides {
			if value == nil {
				delete(base, key)
				continue
			}
			base[key] = value
		}
		return base
	}

	signHS256 := func(t *testing.T, c jwt.MapClaims, secret string) string {
		t.Helper()
		signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString([]byte(secret))
		if err != nil {
			t.Fatal(err)
		}
		return signed
	}

	unsigned, err := jwt.NewWithClaims(jwt.SigningMethodNone, claims(nil)).
		SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatal(err)
	}

	cases := map[string]string{
		"expired":                         signHS256(t, claims(map[string]any{"exp": time.Now().Add(-time.Minute).Unix()}), testSigningToken),
		"signed with another secret":      signHS256(t, claims(nil), "not-the-signing-token"),
		"signed with an empty key":        signHS256(t, claims(nil), ""),
		"alg none":                        unsigned,
		"missing user_id":                 signHS256(t, claims(map[string]any{"user_id": nil}), testSigningToken),
		"missing organisation_id":         signHS256(t, claims(map[string]any{"organisation_id": nil}), testSigningToken),
		"missing email":                   signHS256(t, claims(map[string]any{"email": nil}), testSigningToken),
		"organisation_id is not a string": signHS256(t, claims(map[string]any{"organisation_id": 12345}), testSigningToken),
		"not a token at all":              "garbage",
		"empty":                           "",
	}

	for name, token := range cases {
		t.Run(name, func(t *testing.T) {
			reached := false
			handler := AuthenticationMiddleware(cfg)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
				reached = true
			}))

			request := httptest.NewRequest(http.MethodGet, "/agents", nil)
			request.AddCookie(&http.Cookie{Name: "Authorization", Value: token})
			recorder := httptest.NewRecorder()

			handler.ServeHTTP(recorder, request)

			if reached {
				t.Error("the handler ran: an unauthenticated request reached it")
			}
			if recorder.Code != http.StatusUnauthorized {
				t.Errorf("status = %d, want 401", recorder.Code)
			}
		})
	}
}

// No cookie at all is the same refusal, and worth its own case because it is the
// path every unauthenticated browser takes.
func TestAuthenticationRefusesAMissingCookie(t *testing.T) {

	cfg := variables.ServerServiceConfiguration{JwtSigningToken: testSigningToken}
	handler := AuthenticationMiddleware(cfg)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("the handler ran without a session")
	}))

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/agents", nil))

	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", recorder.Code)
	}
}

// The claim getters read what the middleware set, and return the zero value
// rather than panicking on a context that carries nothing - which is what an
// unauthenticated code path looks like.
//
// A malformed claim is the same as an absent one: uuid.Nil, never a partial
// value that a tenant filter might then compare against.
func TestClaimGettersOnAnEmptyContext(t *testing.T) {

	ctx := context.Background()

	if got := GetUserIdentifier(ctx); got != uuid.Nil {
		t.Errorf("GetUserIdentifier = %v, want the nil uuid", got)
	}
	if got := GetOrganisationIdentifier(ctx); got != uuid.Nil {
		t.Errorf("GetOrganisationIdentifier = %v, want the nil uuid", got)
	}
	if got := GetEmail(ctx); got != "" {
		t.Errorf("GetEmail = %q, want empty", got)
	}

	malformed := context.WithValue(ctx, OrganisationClaim, "not-a-uuid")
	if got := GetOrganisationIdentifier(malformed); got != uuid.Nil {
		t.Errorf("a malformed organisation claim resolved to %v", got)
	}
}
