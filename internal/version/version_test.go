package version

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

// The stamp has to land somewhere. `-X ...version.buildVersion=v1.2.3` against a
// binary with no such variable is silently ignored by the linker, so the agent -
// the one binary an operator downloads rather than builds - was once being
// "stamped" by a Makefile and a release pipeline that had nothing to write to.
func TestCurrentUsesLinkerStamps(t *testing.T) {

	defer stub(t, "v1.2.3", "abc1234", "2026-08-13T10:00:00Z")()

	info := Current()
	if info.Version != "v1.2.3" || info.Commit != "abc1234" || info.Date != "2026-08-13T10:00:00Z" {
		t.Errorf("stamps ignored: %+v", info)
	}
	if info.Go == "" || !strings.Contains(info.Platform, "/") {
		t.Errorf("runtime fields missing: %+v", info)
	}
}

// An unstamped build still identifies itself, from the module's embedded build
// info, rather than reporting empty strings.
func TestCurrentFallsBackToBuildInfo(t *testing.T) {

	defer stub(t, "", "", "")()

	info := Current()
	for name, value := range map[string]string{
		"version": info.Version,
		"commit":  info.Commit,
		"date":    info.Date,
	} {
		if value == "" {
			t.Errorf("%s is empty; the fallback should always name something", name)
		}
	}
}

// The JSON field names are the contract every konfig binary reports and the
// console compares builds on, so renaming one here breaks `konfig version -o
// json`, `konfig-agent version -o json` and GET /version at once.
func TestInfoJSONFieldNames(t *testing.T) {

	encoded, err := json.Marshal(Current())
	if err != nil {
		t.Fatal(err)
	}

	var decoded map[string]any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}

	want := []string{"version", "commit", "date", "modified", "go", "platform"}
	for _, field := range want {
		if _, ok := decoded[field]; !ok {
			t.Errorf("Info is missing the %q field every konfig binary reports", field)
		}
	}
	if len(decoded) != len(want) {
		t.Errorf("Info gained a field the other binaries do not report: got %v, want %v",
			reflect.ValueOf(decoded).MapKeys(), want)
	}
}

// stub sets the linker-stamp variables for one test and returns the restore.
func stub(t *testing.T, version, commit, date string) func() {
	t.Helper()

	previousVersion, previousCommit, previousDate := buildVersion, buildCommit, buildDate
	buildVersion, buildCommit, buildDate = version, commit, date

	return func() {
		buildVersion, buildCommit, buildDate = previousVersion, previousCommit, previousDate
	}
}
