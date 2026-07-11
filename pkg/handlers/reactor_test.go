package handlers

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDecodeReactorBody(t *testing.T) {

	request := httptest.NewRequest("POST", "/reactors", strings.NewReader(`{"name":"r","action":"converge"}`))
	if _, message := decodeReactorBody(request); message != "" {
		t.Errorf("valid converge reactor rejected: %s", message)
	}

	invalid := map[string]string{
		"missing name":       `{"action":"converge"}`,
		"unknown action":     `{"name":"r","action":"nope"}`,
		"run needs function": `{"name":"r","action":"run"}`,
		"webhook needs url":  `{"name":"r","action":"webhook"}`,
	}

	for name, body := range invalid {
		request := httptest.NewRequest("POST", "/reactors", strings.NewReader(body))
		if _, message := decodeReactorBody(request); message == "" {
			t.Errorf("%s: accepted, want a validation error", name)
		}
	}
}
