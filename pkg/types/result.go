package types

// Structured converge results.
//
// A converge's entire output used to be a newline-joined string, and every
// consumer re-derived structure from it: the console sniffed for a summary
// prefix and string-matched verdict words, the CLI grepped the first line, and
// the four-way count had nowhere to live but prose. The agent now reports both.
// The structured half is the product - it makes a diff renderable rather than
// parseable, a per-resource duration possible, and machine-readable CI output a
// fact rather than a promise - and the flat text is derived from it and kept
// for one release so nothing breaks at the seam.

// Verdict is what became of one resource in a state run. The four are
// exhaustive and add up to the resources in the run, which is what lets a
// summary be checked against the lines under it.
type Verdict string

const (
	VerdictChanged   Verdict = "changed"
	VerdictUnchanged Verdict = "unchanged"
	VerdictSkipped   Verdict = "skipped"
	VerdictFailed    Verdict = "failed"
)

// Change is one field a resource moved, old to new. From is empty when the
// resource did not exist before, which reads as "set to" rather than as a
// change from nothing. Neither side ever carries file content: that is what
// Diff is for, and content can be a secret the report is not entitled to
// repeat.
type Change struct {
	Field string `json:"field"`
	From  string `json:"from,omitempty"`
	To    string `json:"to,omitempty"`
}

// ResourceResult is one resource's outcome. Id is "<kind>.<name>", the same id
// requisites and provenance use. Reason carries the detail a verdict alone
// cannot: a failure's message, the requisite that caused a skip, or what a
// change did. Changes is what actually moved, empty for an unchanged resource
// and for one whose applier has not been taught to report yet. Diff is a
// unified diff for a resource whose body differs, on a real converge as much as
// a dry run. DurationMs is what finds the one slow resource in a slow converge.
type ResourceResult struct {
	Id         string   `json:"id"`
	Verdict    Verdict  `json:"verdict"`
	Reason     string   `json:"reason,omitempty"`
	Changes    []Change `json:"changes,omitempty"`
	Diff       string   `json:"diff,omitempty"`
	DurationMs int64    `json:"duration_ms"`
}

// StateReport is a whole converge: every resource's outcome plus the counts.
// The counts are stored rather than derived so a reader that only wants the
// headline does not walk the results, and a truncated or filtered view still
// reports the run's real shape. Text is the flat report derived from Results,
// kept so a consumer reading prose keeps working while it moves to the
// structure above.
type StateReport struct {
	Results   []ResourceResult `json:"results"`
	Changed   int              `json:"changed"`
	Failed    int              `json:"failed"`
	Skipped   int              `json:"skipped"`
	Unchanged int              `json:"unchanged"`
	Text      string           `json:"text,omitempty"`
}

// Total is the number of resources the run covered. The four counts add up to
// it, which is the invariant that makes the summary checkable.
func (r StateReport) Total() int {
	return r.Changed + r.Failed + r.Skipped + r.Unchanged
}

// AnyFailed reports whether the run had a failure, which is what decides a
// task's status - separately from whether it produced a report, since a
// converge that fails partially still has one worth keeping.
func (r StateReport) AnyFailed() bool { return r.Failed > 0 }
