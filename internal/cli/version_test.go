package cli

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/internal/version"
)

// Resolving a build (linker stamps, then the embedded build-info fallback) is
// internal/version's job and is tested there. What is this binary's job is
// printing it, and printing what it was actually given.
func TestVersionPrintsTheCurrentBuild(t *testing.T) {

	info := version.Current()

	output, err := captureOutput(t, func() error { return cmdVersion(nil) })
	if err != nil {
		t.Fatal(err)
	}

	for _, want := range []string{"konfig " + info.Version, "commit:", info.Commit, "built:", "go:"} {
		if !strings.Contains(output, want) {
			t.Errorf("output missing %q:\n%s", want, output)
		}
	}
}

func TestVersionJSON(t *testing.T) {

	output, err := captureOutput(t, func() error { return cmdVersion([]string{"-o", "json"}) })
	if err != nil {
		t.Fatal(err)
	}

	var info version.Info
	if err := json.Unmarshal([]byte(output), &info); err != nil {
		t.Fatalf("not valid json: %v\n%s", err, output)
	}
	if info.Version == "" || info.Go == "" || info.Platform == "" {
		t.Errorf("unexpected json: %+v", info)
	}
}
