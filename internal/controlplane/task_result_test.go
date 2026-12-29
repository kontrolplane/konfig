package controlplane

import (
	"encoding/json"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// A converge's report text reaches the events built from it even though the
// agent no longer sends it as `result`; anything that already has a result
// keeps it, and a report that carries no text, or cannot be read, adds nothing.
func TestTaskResultText(t *testing.T) {

	report := json.RawMessage(`{"text":"file.motd: unchanged\npackage.traefik: unchanged","resources":[]}`)

	cases := []struct {
		name string
		task types.Task
		want string
	}{
		{"converge: text from the report", types.Task{Report: report}, "file.motd: unchanged\npackage.traefik: unchanged"},
		{"result wins when present", types.Task{Result: "hello\n", Report: report}, "hello\n"},
		{"no report", types.Task{}, ""},
		{"report without text (a query's rows)", types.Task{Report: json.RawMessage(`{"rows":[]}`)}, ""},
		{"unreadable report", types.Task{Report: json.RawMessage(`not json`)}, ""},
	}
	for _, c := range cases {
		if got := taskResultText(c.task); got != c.want {
			t.Errorf("%s: taskResultText = %q, want %q", c.name, got, c.want)
		}
	}
}
