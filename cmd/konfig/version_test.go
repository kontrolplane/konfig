package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// With the linker stamps set, they win over the embedded build info.
func TestVersionUsesLinkerStamps(t *testing.T) {

	defer func(version, commit, date string) {
		buildVersion, buildCommit, buildDate = version, commit, date
	}(buildVersion, buildCommit, buildDate)

	buildVersion, buildCommit, buildDate = "v1.2.3", "abc1234", "2026-08-13T10:00:00Z"

	info := currentVersion()
	if info.Version != "v1.2.3" || info.Commit != "abc1234" || info.Date != "2026-08-13T10:00:00Z" {
		t.Errorf("stamps ignored: %+v", info)
	}
	if info.Go == "" || !strings.Contains(info.Platform, "/") {
		t.Errorf("runtime fields missing: %+v", info)
	}

	output, err := captureOutput(t, func() error { return cmdVersion(nil) })
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"konfig v1.2.3", "commit:", "abc1234", "built:", "go:"} {
		if !strings.Contains(output, want) {
			t.Errorf("output missing %q:\n%s", want, output)
		}
	}
}

// Unstamped, the fallback is debug.ReadBuildInfo: never empty, never "unknown"
// for the version.
func TestVersionFallsBackToBuildInfo(t *testing.T) {

	defer func(version, commit, date string) {
		buildVersion, buildCommit, buildDate = version, commit, date
	}(buildVersion, buildCommit, buildDate)

	buildVersion, buildCommit, buildDate = "", "", ""

	info := currentVersion()
	if info.Version == "" {
		t.Error("version is empty")
	}
	if info.Commit == "" || info.Date == "" {
		t.Errorf("commit/date not defaulted: %+v", info)
	}
}

func TestVersionJSON(t *testing.T) {

	defer func(version string) { buildVersion = version }(buildVersion)
	buildVersion = "v9.9.9"

	output, err := captureOutput(t, func() error { return cmdVersion([]string{"-o", "json"}) })
	if err != nil {
		t.Fatal(err)
	}

	var info versionInfo
	if err := json.Unmarshal([]byte(output), &info); err != nil {
		t.Fatalf("not valid json: %v\n%s", err, output)
	}
	if info.Version != "v9.9.9" || info.Go == "" || info.Platform == "" {
		t.Errorf("unexpected json: %+v", info)
	}
}
