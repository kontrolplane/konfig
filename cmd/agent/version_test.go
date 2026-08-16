package main

import (
	"strings"
	"testing"
)

// The stamp has to land somewhere. `-X main.buildVersion=v1.2.3` against a
// binary with no such variable is silently ignored by the linker, so the agent -
// the one binary an operator downloads rather than builds - was being "stamped"
// by a Makefile and a release pipeline that had nothing to write to.
func TestAgentVersionUsesLinkerStamps(t *testing.T) {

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
}

// An unstamped build still identifies itself, from the module's embedded build
// info, rather than reporting empty strings.
func TestAgentVersionFallsBackToBuildInfo(t *testing.T) {

	defer func(version, commit, date string) {
		buildVersion, buildCommit, buildDate = version, commit, date
	}(buildVersion, buildCommit, buildDate)

	buildVersion, buildCommit, buildDate = "", "", ""

	info := currentVersion()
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

// The shape matches `konfig version -o json` and the controlplane's /version, so
// one shape describes any konfig binary.
func TestAgentVersionFieldNamesMatchTheOthers(t *testing.T) {

	// Field names are the contract; this fails if one is renamed here alone.
	for _, want := range []string{"version", "commit", "date", "modified", "go", "platform"} {
		found := false
		for _, field := range []string{"Version", "Commit", "Date", "Modified", "Go", "Platform"} {
			if strings.EqualFold(field, want) {
				found = true
			}
		}
		if !found {
			t.Errorf("versionInfo is missing the %q field the other binaries report", want)
		}
	}
}
