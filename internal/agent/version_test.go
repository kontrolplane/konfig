package agent

import (
	"encoding/json"
	"io"
	"os"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/internal/version"
)

// captureStdout swaps os.Stdout for a pipe and returns what fn printed. The
// version block is a few hundred bytes, comfortably inside the pipe buffer, so
// reading after the write completes cannot block.
func captureStdout(t *testing.T, fn func()) string {
	t.Helper()

	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}

	saved := os.Stdout
	os.Stdout = writer

	fn()

	os.Stdout = saved
	writer.Close()

	output, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	reader.Close()

	return string(output)
}

// Resolving a build (linker stamps, then the embedded build-info fallback) is
// internal/version's job and is tested there. What is this binary's job is
// printing it, and printing what it was actually given.
func TestAgentVersionPrintsTheCurrentBuild(t *testing.T) {

	info := version.Current()

	output := captureStdout(t, func() {
		if code := runVersion(nil); code != 0 {
			t.Fatalf("runVersion exited %d", code)
		}
	})

	for _, want := range []string{"konfig-agent " + info.Version, "commit:", info.Commit, "built:", "go:"} {
		if !strings.Contains(output, want) {
			t.Errorf("output missing %q:\n%s", want, output)
		}
	}
}

// -o json is what tooling reads, so it has to be valid JSON in the shape every
// konfig binary reports rather than the human-readable block.
func TestAgentVersionJSON(t *testing.T) {

	for _, args := range [][]string{{"-o=json"}, {"--json"}, {"-o", "json"}} {

		output := captureStdout(t, func() {
			if code := runVersion(args); code != 0 {
				t.Fatalf("runVersion %v exited %d", args, code)
			}
		})

		var info version.Info
		if err := json.Unmarshal([]byte(output), &info); err != nil {
			t.Fatalf("%v did not print json: %v\n%s", args, err, output)
		}
		if info.Version == "" || info.Go == "" || info.Platform == "" {
			t.Errorf("%v printed an incomplete build: %+v", args, info)
		}
	}
}
