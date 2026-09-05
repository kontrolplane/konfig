package cli

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestFormatEvent covers the rendering of one event, including a job return,
// which carries a status the rendering surfaces.
func TestFormatEvent(t *testing.T) {

	line := `{"category":"job","name":"returned","agent_id":"web-1","data":{"status":"completed"},"timestamp":"2026-07-11T18:38:09Z"}`

	var event eventLine
	if err := json.Unmarshal([]byte(line), &event); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	got := formatEvent(event)
	for _, want := range []string{"job.returned", "web-1", "completed"} {
		if !strings.Contains(got, want) {
			t.Errorf("formatEvent = %q, missing %q", got, want)
		}
	}
}

func TestFormatEventWithoutStatusOrAgent(t *testing.T) {

	var event eventLine
	line := `{"category":"agent","name":"offline","timestamp":"2026-07-11T18:38:09Z"}`
	if err := json.Unmarshal([]byte(line), &event); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	got := formatEvent(event)
	if !strings.Contains(got, "agent.offline") {
		t.Errorf("formatEvent = %q, missing category.name", got)
	}
	if strings.Contains(got, "web-1") {
		t.Errorf("formatEvent = %q, should not invent an agent id", got)
	}
}
