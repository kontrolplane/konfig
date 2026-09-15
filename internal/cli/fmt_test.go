package cli

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// canonicalManifest and canonicalDocument are already in hclwrite's canonical
// form: two-space indent, one space around =, aligned attribute values.
const canonicalManifest = `profile "web" {
  document = "profiles/web.hcl"
  priority = 10
}
`

const canonicalDocument = `file "banner" {
  path    = "/etc/banner"
  mode    = "0644"
  content = "hello"
}
`

// captureOutput swaps os.Stdout for a pipe and returns what fn printed.
func captureOutput(t *testing.T, fn func() error) (string, error) {
	t.Helper()

	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	saved := os.Stdout
	os.Stdout = writer

	callErr := fn()

	os.Stdout = saved
	writer.Close()
	output, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	reader.Close()
	return string(output), callErr
}

func read(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// A canonical repo must come out of fmt bit for bit unchanged, and untouched on
// disk: no rewrite, so no mtime churn and no trailing-newline drift.
func TestFmtLeavesCanonicalFilesAlone(t *testing.T) {

	dir := writeRepo(t, map[string]string{
		"konfig.hcl":       canonicalManifest,
		"profiles/web.hcl": canonicalDocument,
	})

	manifest := filepath.Join(dir, "konfig.hcl")
	before, err := os.Stat(manifest)
	if err != nil {
		t.Fatal(err)
	}

	output, err := captureOutput(t, func() error { return cmdFmt([]string{"-d", dir}) })
	if err != nil {
		t.Fatalf("fmt on a canonical repo failed: %v", err)
	}
	if !strings.Contains(output, "2 file(s) already canonical") {
		t.Errorf("unexpected output %q", output)
	}

	if got := read(t, manifest); got != canonicalManifest {
		t.Errorf("manifest changed:\n%q", got)
	}
	after, err := os.Stat(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if !after.ModTime().Equal(before.ModTime()) {
		t.Error("a canonical file was rewritten (mtime changed)")
	}
}

// A file with no trailing newline is canonical as far as hclwrite is concerned,
// so fmt must not add one.
func TestFmtDoesNotAddTrailingNewline(t *testing.T) {

	body := `file "banner" {
  path = "/etc/banner"
}`
	dir := writeRepo(t, map[string]string{"konfig.hcl": body})

	if _, err := captureOutput(t, func() error { return cmdFmt([]string{"-d", dir}) }); err != nil {
		t.Fatalf("fmt failed: %v", err)
	}
	if got := read(t, filepath.Join(dir, "konfig.hcl")); got != body {
		t.Errorf("fmt added trailing whitespace: %q", got)
	}
}

// TestFmtRewritesMisalignedFile aligns a file and then runs again: the second
// pass must change nothing.
func TestFmtRewritesMisalignedFile(t *testing.T) {

	dir := writeRepo(t, map[string]string{
		"konfig.hcl": canonicalManifest,
		"profiles/web.hcl": `file "banner" {
	path = "/etc/banner"
      mode   =   "0644"
  content="hello"
}
`,
	})

	output, err := captureOutput(t, func() error { return cmdFmt([]string{"-d", dir}) })
	if err != nil {
		t.Fatalf("fmt failed: %v", err)
	}
	if !strings.Contains(output, "profiles/web.hcl") {
		t.Errorf("expected the rewritten file to be named, got %q", output)
	}
	if !strings.Contains(output, "1 of 2 file(s) rewritten") {
		t.Errorf("unexpected summary %q", output)
	}
	if got := read(t, filepath.Join(dir, "profiles", "web.hcl")); got != canonicalDocument {
		t.Errorf("not canonical after fmt:\n%q", got)
	}

	output, err = captureOutput(t, func() error { return cmdFmt([]string{"-d", dir}) })
	if err != nil {
		t.Fatalf("second fmt failed: %v", err)
	}
	if !strings.Contains(output, "already canonical") {
		t.Errorf("fmt is not idempotent: %q", output)
	}
}

// -check is the CI mode: name the offenders, exit non-zero, write nothing.
func TestFmtCheckExitsNonZeroAndWritesNothing(t *testing.T) {

	unformatted := "file \"banner\" {\n  path   = \"/etc/banner\"\n  mode = \"0644\"\n}\n"
	dir := writeRepo(t, map[string]string{
		"konfig.hcl":       canonicalManifest,
		"profiles/web.hcl": unformatted,
	})

	output, err := captureOutput(t, func() error { return cmdFmt([]string{"-d", dir, "-check"}) })
	if err == nil {
		t.Fatal("-check on an unformatted repo should fail")
	}
	if !strings.Contains(err.Error(), "1 of 2 file(s) need formatting") {
		t.Errorf("unexpected error %v", err)
	}
	if !strings.Contains(output, "profiles/web.hcl") {
		t.Errorf("-check should name the file, got %q", output)
	}
	if got := read(t, filepath.Join(dir, "profiles", "web.hcl")); got != unformatted {
		t.Error("-check wrote to the file")
	}

	if _, err := captureOutput(t, func() error { return cmdFmt([]string{"-d", dir, "-check", "-w"}) }); err == nil {
		t.Fatal("-check -w should still fail")
	}
	if got := read(t, filepath.Join(dir, "profiles", "web.hcl")); got != unformatted {
		t.Error("-check -w wrote to the file")
	}
}

// TestFmtDiffShowsChangeWithoutWriting checks -diff reports without writing,
// and that -diff -w both shows the change and applies it.
func TestFmtDiffShowsChangeWithoutWriting(t *testing.T) {

	unformatted := "file \"banner\" {\n  path   = \"/etc/banner\"\n  mode = \"0644\"\n}\n"
	dir := writeRepo(t, map[string]string{
		"konfig.hcl":       canonicalManifest,
		"profiles/web.hcl": unformatted,
	})

	output, err := captureOutput(t, func() error { return cmdFmt([]string{"-d", dir, "-diff"}) })
	if err != nil {
		t.Fatalf("-diff should not fail: %v", err)
	}
	for _, want := range []string{
		"--- a/profiles/web.hcl",
		"+++ b/profiles/web.hcl",
		"@@ -1,4 +1,4 @@",
		"-  path   = \"/etc/banner\"",
		"+  path = \"/etc/banner\"",
		" }",
	} {
		if !strings.Contains(output, want) {
			t.Errorf("diff missing %q:\n%s", want, output)
		}
	}
	if got := read(t, filepath.Join(dir, "profiles", "web.hcl")); got != unformatted {
		t.Error("-diff wrote to the file")
	}

	if _, err := captureOutput(t, func() error { return cmdFmt([]string{"-d", dir, "-diff", "-w"}) }); err != nil {
		t.Fatalf("-diff -w failed: %v", err)
	}
	if got := read(t, filepath.Join(dir, "profiles", "web.hcl")); got == unformatted {
		t.Error("-diff -w did not write")
	}
}

// Invalid HCL must be reported, never reformatted: hclwrite's formatter is a
// token re-spacer that mangles a broken file rather than refusing it.
func TestFmtInvalidFileIsReportedAndLeftAlone(t *testing.T) {

	broken := "file \"banner\" {\n  path = \n}\n"
	dir := writeRepo(t, map[string]string{
		"konfig.hcl":          canonicalManifest,
		"profiles/broken.hcl": broken,
	})

	if _, err := captureOutput(t, func() error { return cmdFmt([]string{"-d", dir}) }); err == nil {
		t.Fatal("a syntactically invalid file should fail fmt")
	} else if !strings.Contains(err.Error(), "could not be parsed") {
		t.Errorf("unexpected error %v", err)
	}
	if got := read(t, filepath.Join(dir, "profiles", "broken.hcl")); got != broken {
		t.Errorf("invalid file was rewritten:\n%q", got)
	}
}

func TestFmtEmptyDirectory(t *testing.T) {
	if _, _, _, err := formatRepo(t.TempDir()); err == nil {
		t.Fatal("expected an error for a directory with no .hcl files")
	}
}

func TestHclFilesSkipsArtifactsAndDotDirs(t *testing.T) {

	dir := writeRepo(t, map[string]string{
		"konfig.hcl":          canonicalManifest,
		"modules/motd.hcl":    canonicalDocument,
		"profiles/web.hcl":    canonicalDocument,
		"files/nomad-job.hcl": "job \"x\" {}\n",
		".git/config.hcl":     "broken =\n",
		"README.md":           "# repo\n",
	})

	files, err := hclFiles(dir)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"konfig.hcl", "modules/motd.hcl", "profiles/web.hcl"}
	if strings.Join(files, ",") != strings.Join(want, ",") {
		t.Errorf("hclFiles = %v, want %v", files, want)
	}
}

// A realistic multi-file config repo, committed as a fixture, is canonical and
// parses. Two assertions rather than one, because the fixture is the only
// konfig.hcl in the repository and both gates are worth having on it.
//
// This replaces a test that copied ~/personal/konfig-state - a sibling of the
// author's checkout. It skipped when absent, so CI was green and never
// exercised it, and it *failed* on any machine that happened to have that
// directory with an unformatted file in it, reporting a formatting drift in an
// unrelated repository as a konfig test failure. I hit exactly that. A test
// whose result depends on what else is in $HOME is not a test of konfig.
//
// Copied to a temp dir before -check runs, so a future -w in this test can
// never rewrite the committed fixture.
func TestFmtAndValidateAgainstTheFixtureRepo(t *testing.T) {

	source := filepath.Join("testdata", "repo")

	dir := t.TempDir()
	if err := os.CopyFS(dir, os.DirFS(source)); err != nil {
		t.Fatalf("copying the fixture repo: %v", err)
	}

	output, err := captureOutput(t, func() error { return cmdFmt([]string{"-d", dir, "-check"}) })
	if err != nil {
		t.Fatalf("-check against the fixture repo failed: %v\n%s", err, output)
	}
	if !strings.Contains(output, "already canonical") {
		t.Errorf("fmt -check said %q, want the fixture to be canonical", output)
	}

	// And that it still parses. Without this the fixture could drift into
	// something canonical-but-invalid, which is the shape that makes an
	// example config worse than none.
	output, err = captureOutput(t, func() error { return cmdValidate([]string{"-d", dir}) })
	if err != nil {
		t.Fatalf("validate against the fixture repo failed: %v\n%s", err, output)
	}
}
