package middlewares

import (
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
