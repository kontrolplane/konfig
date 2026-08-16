package controlplane

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/kontrolplane/konfig/pkg/variables"
)

// The login page renders from this endpoint, so a wrong answer means an operator
// is shown a door that does not open (or none at all).
func TestAuthenticationMethods(t *testing.T) {

	cases := []struct {
		name string
		auth bool
		cfg  variables.ServerServiceConfiguration
		want map[string]bool
	}{
		{
			name: "no database: authentication off",
			want: map[string]bool{"enabled": false, "github": false, "basic": false},
		},
		{
			name: "github app configured",
			auth: true,
			cfg: variables.ServerServiceConfiguration{
				GithubClientId:     "id",
				GithubClientSecret: "secret",
			},
			want: map[string]bool{"enabled": true, "github": true, "basic": false},
		},
		{
			name: "username and password configured",
			auth: true,
			cfg: variables.ServerServiceConfiguration{
				BasicAuthUser:     "admin",
				BasicAuthPassword: "admin",
			},
			want: map[string]bool{"enabled": true, "github": false, "basic": true},
		},
		{
			name: "half-configured github does not count",
			auth: true,
			cfg:  variables.ServerServiceConfiguration{GithubClientId: "id"},
			want: map[string]bool{"enabled": true, "github": false, "basic": false},
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			cp := NewControlplane(nil, nil)
			if testCase.auth {
				// The handler only reads the configuration; the handle is never used.
				cp.authDB = &sql.DB{}
				cp.authConfig = testCase.cfg
			}

			recorder := httptest.NewRecorder()
			cp.authenticationMethods(recorder, httptest.NewRequest(http.MethodGet, "/authentication/methods", nil))

			if recorder.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", recorder.Code)
			}

			var got map[string]bool
			if err := json.Unmarshal(recorder.Body.Bytes(), &got); err != nil {
				t.Fatalf("decoding response: %v", err)
			}
			for key, want := range testCase.want {
				if got[key] != want {
					t.Errorf("%s = %v, want %v (body %s)", key, got[key], want, recorder.Body.String())
				}
			}
		})
	}
}
