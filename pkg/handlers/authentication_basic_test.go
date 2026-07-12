package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/kontrolplane/konfig/pkg/variables"
)

// Wrong or missing credentials must be rejected before the handler ever reaches
// the database, so a nil db is safe here — the rejection is the whole point.
func TestBasicLoginRejectsBadCredentials(t *testing.T) {

	cfg := variables.ServerServiceConfiguration{BasicAuthUser: "admin", BasicAuthPassword: "secret"}
	handler := BasicLogin(cfg, nil)

	cases := []struct {
		name       string
		setAuth    bool
		user, pass string
	}{
		{"no header", false, "", ""},
		{"wrong password", true, "admin", "nope"},
		{"wrong user", true, "root", "secret"},
	}

	for _, tc := range cases {
		request := httptest.NewRequest(http.MethodPost, "/authentication/login", nil)
		if tc.setAuth {
			request.SetBasicAuth(tc.user, tc.pass)
		}
		recorder := httptest.NewRecorder()

		handler(recorder, request)

		if recorder.Code != http.StatusUnauthorized {
			t.Errorf("%s: status = %d, want %d", tc.name, recorder.Code, http.StatusUnauthorized)
		}
	}
}
