package agent

import (
	"encoding/json"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

// A query answers a question rather than taking an action, and its answer has to
// be **data**: all six fleet functions were actions, so "how full is /var across
// the fleet" meant `command 'df -h'` and a thousand lines to eyeball.
//
// The flat text stays readable on its own, for anything still reading
// prose, and its columns are ordered so two agents' output lines up - which
// is what makes grouping by the whole line meaningful. And it marshals,
// since the whole point is that it rides the task's structured field.
func TestQueryReturnsStructuredRows(t *testing.T) {

	text, result, err := runQuery(map[string]interface{}{"query": "disk", "path": "/"})
	if err != nil {
		t.Fatal(err)
	}

	if result.Query != "disk" || len(result.Rows) != 1 {
		t.Fatalf("result = %+v, want one disk row", result)
	}
	row := result.Rows[0]
	if row["mount_point"] != "/" {
		t.Errorf("mount_point = %q, want the path asked for", row["mount_point"])
	}
	used, err := strconv.Atoi(row["used_percent"])
	if err != nil || used < 0 || used > 100 {
		t.Errorf("used_percent = %q, want a percentage", row["used_percent"])
	}

	if !strings.Contains(text, "mount_point=/") {
		t.Errorf("text = %q, want key=value pairs", text)
	}
	if strings.Index(text, "free=") > strings.Index(text, "mount_point=") {
		t.Errorf("columns are not in a stable order: %q", text)
	}

	if _, err := json.Marshal(result); err != nil {
		t.Fatal(err)
	}
}

// TestQueryRefusesWhatItCannotAnswer checks an unknown kind names what is
// available rather than failing blankly: this is the error an operator hits
// while learning the verb.
func TestQueryRefusesWhatItCannotAnswer(t *testing.T) {

	if _, _, err := runQuery(map[string]interface{}{}); err == nil {
		t.Error("a query with no kind was accepted")
	}

	_, _, err := runQuery(map[string]interface{}{"query": "cpu"})
	if err == nil {
		t.Fatal("an unknown query kind was accepted")
	}
	if !strings.Contains(err.Error(), "disk") {
		t.Errorf("the error should list the kinds available: %v", err)
	}
}

// The /proc-backed queries are unavailable on macOS, where a development agent
// runs. They must say so rather than reporting a zero an operator would read as
// a real measurement.
//
// On Linux they are expected to work, which is the case that matters.
func TestQueriesExplainAnUnreadableHost(t *testing.T) {

	if runtime.GOOS == "linux" {
		for _, kind := range []string{"memory", "load", "uptime"} {
			if _, result, err := runQuery(map[string]interface{}{"query": kind}); err != nil {
				t.Errorf("%s failed on linux: %v", kind, err)
			} else if len(result.Rows) == 0 {
				t.Errorf("%s returned no rows", kind)
			}
		}
		return
	}

	for _, kind := range []string{"load", "uptime"} {
		_, _, err := runQuery(map[string]interface{}{"query": kind})
		if err == nil {
			t.Errorf("%s reported success on a host with no /proc", kind)
			continue
		}
		if !strings.Contains(err.Error(), "not readable") {
			t.Errorf("%s should say it cannot read the host: %v", kind, err)
		}
	}
}

// Interfaces are one row per address rather than per NIC, so grouping by subnet
// is a group-by rather than a parse, and loopback is excluded because every host
// has it and it distinguishes nothing.
func TestInterfaceQueryShape(t *testing.T) {

	_, result, err := runQuery(map[string]interface{}{"query": "interfaces"})
	if err != nil {
		t.Fatal(err)
	}

	for _, row := range result.Rows {
		if row["address"] == "127.0.0.1" {
			t.Error("loopback was included; every host has it and it distinguishes nothing")
		}
		if row["interface"] == "" || row["prefix"] == "" {
			t.Errorf("row is missing its grouping columns: %+v", row)
		}
	}
}
