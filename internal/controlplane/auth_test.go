package controlplane

import "testing"

// TestAuthorizeAgent covers the shared-token fallback, which is what an agent
// with no identity of its own falls back to. With no configured token and no
// database the check is disabled and every agent is admitted, unassigned.
func TestAuthorizeAgent(t *testing.T) {

	withToken := NewControlplane(nil, nil)
	withToken.SetAgentToken("secret")

	cases := []struct {
		name    string
		payload map[string]interface{}
		want    bool
	}{
		{"matching token", map[string]interface{}{"token": "secret"}, true},
		{"wrong token", map[string]interface{}{"token": "nope"}, false},
		{"missing token", map[string]interface{}{}, false},
	}

	for _, testCase := range cases {
		_, got := withToken.authorizeAgent(t.Context(), "agent-1", testCase.payload)
		if got != testCase.want {
			t.Errorf("%s: authorizeAgent = %v, want %v", testCase.name, got, testCase.want)
		}
	}

	open := NewControlplane(nil, nil)
	if _, ok := open.authorizeAgent(t.Context(), "agent-1", map[string]interface{}{}); !ok {
		t.Error("expected open controlplane to admit an agent with no token")
	}
}
