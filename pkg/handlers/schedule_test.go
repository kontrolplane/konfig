package handlers

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDecodeScheduleBody(t *testing.T) {

	valid := map[string]string{
		"run":           `{"name":"nightly","cron":"0 3 * * *","kind":"run","target":{"function":"converge"}}`,
		"orchestration": `{"name":"deploy","cron":"*/30 * * * *","kind":"orchestration","target":{"orchestration_id":"11111111-1111-1111-1111-111111111111"}}`,
	}
	for name, body := range valid {
		request := httptest.NewRequest("POST", "/schedules", strings.NewReader(body))
		if _, message := decodeScheduleBody(request); message != "" {
			t.Errorf("%s: valid schedule rejected: %s", name, message)
		}
	}

	invalid := map[string]string{
		"missing name":        `{"cron":"* * * * *","kind":"run","target":{"function":"ping"}}`,
		"bad cron":            `{"name":"x","cron":"nope","kind":"run","target":{"function":"ping"}}`,
		"unknown kind":        `{"name":"x","cron":"* * * * *","kind":"bogus","target":{}}`,
		"run no function":     `{"name":"x","cron":"* * * * *","kind":"run","target":{}}`,
		"orchestration no id": `{"name":"x","cron":"* * * * *","kind":"orchestration","target":{}}`,
	}
	for name, body := range invalid {
		request := httptest.NewRequest("POST", "/schedules", strings.NewReader(body))
		if _, message := decodeScheduleBody(request); message == "" {
			t.Errorf("%s: accepted, want a validation error", name)
		}
	}
}
