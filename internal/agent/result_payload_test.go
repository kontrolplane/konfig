package agent

import (
	"encoding/json"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// A converge result carries its report once, not the report plus a second copy
// of the report's prose.
//
// executeTaskType returns report.Text as the flat result *and* the whole
// StateReport, which contains Text again and every Diff a third time. Every row
// in the tasks table stored `result` and `report->>'text'` byte-identical -
// measured on a live fleet, 172 of 172 rows, 107 kB against 229 kB of report -
// and the doubling brought the 1 MB bus ceiling forward to half the resource
// count it should have been, at which point publish() discards the whole report
// and the converge that actually changed the host is the one with no detail.
func TestAConvergeResultDoesNotCarryItsTextTwice(t *testing.T) {

	report := types.StateReport{
		Results: []types.ResourceResult{{Id: "file.motd", Verdict: types.VerdictChanged}},
		Changed: 1,
		Text:    "file.motd: changed",
	}

	converge := resultPayload(report.Text, &report, nil)

	if _, duplicated := converge["result"]; duplicated {
		t.Error("a converge sent result alongside report; the two are byte-identical and both are stored")
	}
	if _, sent := converge["report"]; !sent {
		t.Fatal("the report itself was dropped")
	}

	// The text is still reachable, which is what makes dropping the copy safe:
	// storage reads COALESCE(NULLIF(report->>'text',''), result).
	encoded, err := json.Marshal(converge["report"])
	if err != nil {
		t.Fatal(err)
	}
	var decoded types.StateReport
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Text != report.Text {
		t.Errorf("report text = %q, want it preserved inside the report", decoded.Text)
	}
}

// A `query` task returns both too, but there they are different things - prose
// in one, rows in the other - and its report carries no `text` for a reader to
// fall back to, so it must keep sending result.
func TestAQueryResultKeepsItsText(t *testing.T) {

	query := resultPayload("3 packages", []map[string]string{{"package": "nginx"}}, nil)

	if _, sent := query["result"]; !sent {
		t.Error("a query lost its result text, which its report has no field to carry")
	}
	if _, sent := query["report"]; !sent {
		t.Error("a query lost its rows")
	}
}

// A failure carries its reason whatever else it carries, since that is what the
// controlplane keys "this task failed" on.
func TestAFailedTaskAlwaysCarriesItsError(t *testing.T) {

	payload := resultPayload("", nil, errTestFailure)

	reason, sent := payload["error"].(string)
	if !sent || reason != errTestFailure.Error() {
		t.Errorf("error = %v, want the failure reason", payload["error"])
	}
}

var errTestFailure = &testError{"converge failed"}

type testError struct{ message string }

func (e *testError) Error() string { return e.message }
