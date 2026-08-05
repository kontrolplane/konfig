package config

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestParseManifest(t *testing.T) {

	dir := t.TempDir()
	write(t, dir, "profiles/web.hcl", `file "motd" { path = "/etc/motd" content = "hi\n" }`)
	write(t, dir, "modules/traefik.hcl", `package "traefik" { ensure = "present" }`)
	write(t, dir, ManifestFile, `
profile "web" {
  priority = 10
  document = "profiles/web.hcl"
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }
  include "traefik" {
    args = { port = "80" }
  }
}

value "web" {
  priority = 5
  data     = { env = "prod" }
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }
}

module "traefik" {
  document = "modules/traefik.hcl"
  parameter "port" {
    default = "80"
  }
}
`)

	manifest, found, err := ParseManifest(dir)
	if err != nil {
		t.Fatalf("ParseManifest failed: %v", err)
	}
	if !found {
		t.Fatal("expected found=true")
	}

	if len(manifest.Profiles) != 1 {
		t.Fatalf("got %d profiles, want 1", len(manifest.Profiles))
	}
	p := manifest.Profiles[0]
	if p.Name != "web" || p.Priority != 10 {
		t.Errorf("unexpected profile: %+v", p)
	}
	// The document path is resolved to the referenced file's body.
	if p.Document != `file "motd" { path = "/etc/motd" content = "hi\n" }` {
		t.Errorf("unexpected document: %q", p.Document)
	}
	if len(p.Selector.Requirements) != 1 || p.Selector.Requirements[0].Fact != "role" ||
		p.Selector.Requirements[0].Operator != types.OperatorEquals || p.Selector.Requirements[0].Value != "web" {
		t.Errorf("unexpected selector: %+v", p.Selector)
	}
	if len(p.Includes) != 1 || p.Includes[0].Module != "traefik" || p.Includes[0].Args["port"] != "80" {
		t.Errorf("unexpected includes: %+v", p.Includes)
	}

	if len(manifest.Values) != 1 || manifest.Values[0].Data["env"] != "prod" || manifest.Values[0].Priority != 5 {
		t.Errorf("unexpected values: %+v", manifest.Values)
	}

	if len(manifest.Modules) != 1 || manifest.Modules[0].Name != "traefik" ||
		len(manifest.Modules[0].Parameters) != 1 || manifest.Modules[0].Parameters[0].Default != "80" {
		t.Errorf("unexpected modules: %+v", manifest.Modules)
	}
}

func TestParseManifestMissing(t *testing.T) {
	_, found, err := ParseManifest(t.TempDir())
	if err != nil {
		t.Fatalf("expected nil error for missing manifest, got %v", err)
	}
	if found {
		t.Fatal("expected found=false when no konfig.hcl present")
	}
}

func TestParseManifestBadDocumentPath(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, ManifestFile, `profile "web" { document = "../escape.hcl" }`)

	if _, _, err := ParseManifest(dir); err == nil {
		t.Fatal("expected error for a document path escaping the repo")
	}
}

func write(t *testing.T, dir, rel, content string) {
	t.Helper()
	path := filepath.Join(dir, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
