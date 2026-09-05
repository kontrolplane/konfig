package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A document must be a regular file. The lexical containment check passes for
// "files/link" because the cleaned path is inside the repo, so without a mode
// check os.ReadFile would follow the link and turn any file the controlplane can
// read into a profile document rendered onto every matching agent.
func TestParseManifestRejectsSymlinkedDocument(t *testing.T) {

	repo := t.TempDir()
	secret := filepath.Join(repo, "secret.txt")
	if err := os.WriteFile(secret, []byte("root:$6$hash\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, filepath.Join(repo, "linked.hcl")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	manifest := `profile "web" {
  document = "linked.hcl"
}`
	if err := os.WriteFile(filepath.Join(repo, ManifestFile), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}

	parsed, found, err := ParseManifest(repo)
	if !found {
		t.Fatal("manifest should have been found")
	}
	if err == nil {
		t.Fatal("expected a symlinked document to be rejected")
	}
	for _, p := range parsed.Profiles {
		if strings.Contains(p.Document, "root:") {
			t.Fatal("the symlink target's content reached a profile document")
		}
	}
}

// The same hole one directory up: the document itself is a regular file, but a
// parent component is a link out of the repo, so containment has to be re-checked
// after symlinks are resolved.
func TestParseManifestRejectsSymlinkedParentDirectory(t *testing.T) {

	root := t.TempDir()
	repo := filepath.Join(root, "repo")
	outside := filepath.Join(root, "outside")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "doc.hcl"), []byte(`file "x" {
  path    = "/tmp/x"
  content = "leaked"
}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(repo, "linked")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	manifest := `profile "web" {
  document = "linked/doc.hcl"
}`
	if err := os.WriteFile(filepath.Join(repo, ManifestFile), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}

	if _, _, err := ParseManifest(repo); err == nil {
		t.Fatal("expected a document behind a symlinked directory to be rejected")
	}
}

// A real document in a real directory must still parse: the resolution added for
// the checks above must not reject legitimate config, including on platforms where
// the temp dir itself sits behind a symlink (/var -> /private/var on macOS).
func TestParseManifestAcceptsRegularDocument(t *testing.T) {

	repo := t.TempDir()
	if err := os.MkdirAll(filepath.Join(repo, "profiles"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "profiles", "web.hcl"), []byte(`package "nginx" {
  ensure = "present"
}`), 0o644); err != nil {
		t.Fatal(err)
	}
	manifest := `profile "web" {
  document = "profiles/web.hcl"
}`
	if err := os.WriteFile(filepath.Join(repo, ManifestFile), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}

	parsed, found, err := ParseManifest(repo)
	if err != nil || !found {
		t.Fatalf("a regular document should parse, got found=%v err=%v", found, err)
	}
	if len(parsed.Profiles) != 1 || !strings.Contains(parsed.Profiles[0].Document, "nginx") {
		t.Fatalf("unexpected parse result: %+v", parsed.Profiles)
	}
}

// A nesting bomb must be refused before HCL sees it. The parser recurses per
// block, and a deep enough document overflows the stack, which is a fatal runtime
// error no recover can contain: the process dies, and since this runs in the sync
// loop it dies again on restart. The bound is the only defence, so this asserts an
// error rather than a crash.
func TestParseManifestRejectsDeepNesting(t *testing.T) {

	repo := t.TempDir()
	var b strings.Builder
	depth := maxManifestDepth + 10
	for i := 0; i < depth; i++ {
		fmt.Fprintf(&b, "profile \"p%d\" {\n", i)
	}
	for i := 0; i < depth; i++ {
		b.WriteString("}\n")
	}
	if err := os.WriteFile(filepath.Join(repo, ManifestFile), []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}

	_, found, err := ParseManifest(repo)
	if !found {
		t.Fatal("manifest should have been found")
	}
	if err == nil {
		t.Fatal("expected deeply nested blocks to be rejected")
	}
	if !strings.Contains(err.Error(), "deep") {
		t.Errorf("error should explain the nesting bound, got %q", err)
	}
}

func TestCheckManifestBoundsSize(t *testing.T) {

	if err := checkManifestBounds(make([]byte, maxManifestBytes)); err != nil {
		t.Errorf("a manifest at exactly the limit should be accepted, got %v", err)
	}
	err := checkManifestBounds(make([]byte, maxManifestBytes+1))
	if err == nil {
		t.Fatal("expected a manifest over the byte limit to be rejected")
	}
	if !strings.Contains(err.Error(), ManifestFile) {
		t.Errorf("error should name the file, got %q", err)
	}
}

// The depth scan skips strings and comments, so the constructs a real manifest is
// full of - interpolations, commented-out blocks - must not read as structure.
func TestMaxBlockDepthIgnoresStringsAndComments(t *testing.T) {

	cases := map[string]struct {
		src  string
		want int
	}{
		"flat block": {"profile \"a\" {\n}\n", 1},
		"nested block": {`orchestration "o" {
  step "s" {
    requirement {
    }
  }
}`, 3},
		// value + data is two levels; the interpolations inside the string are
		// skipped entirely rather than counted and cancelled out.
		"interpolation is balanced": {`value "v" {
  data = {
    host = "${hostname}-${value.env}"
  }
}`, 2},
		"unbalanced brace in a string": {`value "v" {
  data = {
    snippet = "if (x) { echo"
  }
}`, 2},
		"brace in a line comment":  {"# a comment with {{{ braces\nprofile \"a\" {\n}\n", 1},
		"brace in a slash comment": {"// {{{\nprofile \"a\" {\n}\n", 1},
		"brace in a block comment": {"/* {{{\n {{{ */\nprofile \"a\" {\n}\n", 1},
		"escaped quote in a string": {`value "v" {
  data = {
    q = "a \" brace { here"
  }
}`, 2},
		"no braces at all": {"# nothing\n", 0},
	}

	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if got := maxBlockDepth([]byte(tc.src)); got != tc.want {
				t.Errorf("maxBlockDepth = %d, want %d", got, tc.want)
			}
		})
	}
}

// The bound must not reject the shape of a real manifest, so run it over one with
// every block kind the parser accepts.
func TestCheckManifestBoundsAcceptsRealisticManifest(t *testing.T) {

	manifest := `# the org's config
value "fleet" {
  data = {
    ntp_pool = "pool.ntp.org"
    banner   = "welcome to ${hostname}"
  }
}

profile "baseline" {
  document = "profiles/baseline.hcl"

  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }
}

orchestration "rolling_deploy" {
  step "converge_database" {
    function = "converge"

    requirement {
      fact     = "role"
      operator = "equals"
      value    = "database"
    }
  }
}

schedule "nightly_converge" {
  cron     = "0 3 * * *"
  function = "converge"
}
`
	if err := checkManifestBounds([]byte(manifest)); err != nil {
		t.Fatalf("a realistic manifest must pass the bounds check, got %v", err)
	}
	if depth := maxBlockDepth([]byte(manifest)); depth > 4 {
		t.Errorf("realistic manifest measured %d deep, which suggests the scan is miscounting", depth)
	}
}
