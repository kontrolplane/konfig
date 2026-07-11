package handlers

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDecodeOrchestrationBody(t *testing.T) {

	valid := `{"name":"deploy","steps":[{"name":"migrate","function":"command","args":{"command":"/opt/migrate.sh"}},{"name":"restart","function":"converge","require":["migrate"]}]}`
	request := httptest.NewRequest("POST", "/orchestrations", strings.NewReader(valid))
	if _, message := decodeOrchestrationBody(request); message != "" {
		t.Errorf("valid orchestration rejected: %s", message)
	}

	invalid := map[string]string{
		"missing name":      `{"steps":[{"name":"a","function":"ping"}]}`,
		"no steps":          `{"name":"x","steps":[]}`,
		"step missing name": `{"name":"x","steps":[{"function":"ping"}]}`,
		"step no function":  `{"name":"x","steps":[{"name":"a"}]}`,
		"duplicate step":    `{"name":"x","steps":[{"name":"a","function":"ping"},{"name":"a","function":"ping"}]}`,
		"unknown require":   `{"name":"x","steps":[{"name":"a","function":"ping","require":["ghost"]}]}`,
	}

	for name, body := range invalid {
		request := httptest.NewRequest("POST", "/orchestrations", strings.NewReader(body))
		if _, message := decodeOrchestrationBody(request); message == "" {
			t.Errorf("%s: accepted, want a validation error", name)
		}
	}
}
