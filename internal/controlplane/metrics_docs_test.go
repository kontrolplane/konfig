package controlplane

import (
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// The in-app metrics documentation is a call site of the exposition, and it
// drifted the way documentation does: the page named two series while the
// endpoint serves twenty-eight. Nobody notices, because the page still reads as
// if it were the list.
//
// So the list is gated. The authority is `metric()`, the one function that
// writes a HELP line - five series are conditional on a database being attached
// (connection stats, git sync age), so a scrape from a controlplane without one
// proves those absent when they are merely not applicable, and a gate that
// called them undocumented-in-reverse would be wrong five times out of
// twenty-eight. The live scrape is still used, to prove this file is reading
// the exposition rather than something that looks like it.
//
// What is not gated is the grouping or the wording. Those are editorial, and a
// test that insisted on them would be a test of prose.

var (
	// declaredMetric matches the name in `metric(out, "konfig_x", ...)`.
	declaredMetric = regexp.MustCompile(`metric\(out, "(konfig_[a-z_]+)"`)

	// helpLine matches the name in an exposed "# HELP konfig_x ...".
	helpLine = regexp.MustCompile(`(?m)^# HELP (konfig_[a-z_]+) `)

	// documentedMetric matches a metric named inside a <code> tag on the docs
	// page, so a name appearing only as part of a longer one does not count.
	documentedMetric = regexp.MustCompile(`>(konfig_[a-z_]+)<`)
)

// TestDocumentationListsEveryMetric gates the metrics page against the endpoint
// in both directions. Everything a real scrape emits must be in the documented
// set, or the regex has stopped describing how a metric gets written and the
// gate is measuring nothing; and a series the page describes that the endpoint
// does not serve sends an operator off to write an alert on nothing.
func TestDocumentationListsEveryMetric(t *testing.T) {

	source, err := os.ReadFile("metrics.go")
	if err != nil {
		t.Fatalf("reading metrics.go: %v", err)
	}
	declared := names(declaredMetric.FindAllStringSubmatch(string(source), -1))
	if len(declared) == 0 {
		t.Fatal("no metric() calls found in metrics.go; this gate is reading the wrong thing")
	}

	cp := controlplaneWithMetrics(t)
	for exposed := range names(helpLine.FindAllStringSubmatch(scrape(t, cp), -1)) {
		if !declared[exposed] {
			t.Errorf("%s is served but is not declared through metric(); the gate's regex is stale", exposed)
		}
	}

	// content.tsx, not View.tsx. The documentation page was split during the
	// console pass - the view kept the chrome and the prose moved to
	// content.tsx - and this gate read the path rather than the content, so it
	// went from checking 28 metrics to checking none and reported every one of
	// them as undocumented. The metric list itself never moved out of the
	// repository; only this path went stale.
	page, err := os.ReadFile("../../client/src/features/documentation/views/content.tsx")
	if err != nil {
		t.Fatalf("reading the documentation page: %v", err)
	}
	documented := names(documentedMetric.FindAllStringSubmatch(string(page), -1))

	if missing := absent(declared, documented); len(missing) > 0 {
		t.Errorf("metrics served by /metrics and absent from the documentation page: %s\n"+
			"add them to the deployment section's metric list", strings.Join(missing, ", "))
	}
	if invented := absent(documented, declared); len(invented) > 0 {
		t.Errorf("metrics the documentation page names that /metrics does not serve: %s",
			strings.Join(invented, ", "))
	}
}

// The shipped dashboard and alerts are the other documentation of the metrics,
// and they fail worse than prose does: a panel querying a series that no longer
// exists renders "no data", which is indistinguishable from a healthy zero, and
// an alert on one never fires at all. Neither says it is broken.
//
// Only this direction is gated. Requiring every series to be on the dashboard
// would be requiring a panel per series, and the dashboard is deliberately a
// starting point rather than an exhaustive one.
//
// A histogram is queried through the series the exposition derives from it,
// which are not themselves declared through metric().
func TestShippedDashboardQueriesRealMetrics(t *testing.T) {

	source, err := os.ReadFile("metrics.go")
	if err != nil {
		t.Fatalf("reading metrics.go: %v", err)
	}
	declared := names(declaredMetric.FindAllStringSubmatch(string(source), -1))

	for _, file := range []string{"dashboard.json", "alerts.yml", "README.md"} {
		path := "../../examples/grafana/" + file
		content, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("reading %s: %v", path, err)
		}

		referenced := map[string]bool{}
		for _, match := range regexp.MustCompile(`konfig_[a-z_]+`).FindAllString(string(content), -1) {
			name := strings.TrimSuffix(strings.TrimSuffix(strings.TrimSuffix(match, "_bucket"), "_sum"), "_count")
			referenced[name] = true
		}
		if len(referenced) == 0 {
			t.Errorf("%s references no konfig metric at all; is it still the file this gate thinks it is?", file)
		}

		if invented := absent(referenced, declared); len(invented) > 0 {
			t.Errorf("%s queries metrics that /metrics does not serve: %s\n"+
				"a panel on a missing series renders as no-data, which reads the same as healthy",
				file, strings.Join(invented, ", "))
		}
	}
}

// names collects the first capture group of each match into a set.
func names(matches [][]string) map[string]bool {
	out := map[string]bool{}
	for _, match := range matches {
		out[match[1]] = true
	}
	return out
}

// absent returns the members of a that b does not hold, ordered so a failure
// reads the same way twice.
func absent(a, b map[string]bool) []string {
	out := []string{}
	for value := range a {
		if !b[value] {
			out = append(out, value)
		}
	}
	sort.Strings(out)
	return out
}
