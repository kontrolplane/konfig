package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeRepo lays a config repo fixture out under a temp dir.
func writeRepo(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, content := range files {
		path := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestValidateRepoValid(t *testing.T) {

	dir := writeRepo(t, map[string]string{
		"konfig.hcl": `
profile "web" {
  document = "profiles/web.hcl"
  include "motd" {
    args = { role = "web" }
  }
}

value "fleet" {
  data = { environment = "production" }
}

module "motd" {
  document = "modules/motd.hcl"
  parameter "role" {
    default = "unknown"
  }
}
`,
		"profiles/web.hcl": `
file "banner" {
  path   = "/etc/banner"
  source = "konfig://banner.txt"
}
`,
		"modules/motd.hcl": `
file "motd" {
  path    = "/etc/motd"
  content = "host ${hostname}, role ${params.role}, environment ${value.environment}"
}
`,
		"files/banner.txt": "hello\n",
	})

	summary, problems, err := validateRepo(dir)
	if err != nil {
		t.Fatalf("validateRepo failed: %v", err)
	}
	if len(problems) != 0 {
		t.Fatalf("expected no problems, got %v", problems)
	}
	if summary != "valid: 1 profiles, 1 values, 1 modules, 0 reactors, 0 orchestrations, 0 schedules, 0 ssh hosts" {
		t.Errorf("unexpected summary %q", summary)
	}
}

func TestValidateRepoProblems(t *testing.T) {

	dir := writeRepo(t, map[string]string{
		"konfig.hcl": `
profile "web" {
  document = "profiles/web.hcl"
  include "missing-module" {
    args = {}
  }
}

module "broken" {
  document = "modules/broken.hcl"
}
`,
		"profiles/web.hcl": `
file "banner" {
  path   = "/etc/banner"
  source = "konfig://absent.txt"
}
`,
		"modules/broken.hcl": `
package "bad" {
  ensure = "sideways"
}
`,
	})

	_, problems, err := validateRepo(dir)
	if err != nil {
		t.Fatalf("validateRepo failed: %v", err)
	}

	expect := []string{"unknown module", "konfig://absent.txt", "invalid ensure"}
	for _, fragment := range expect {
		found := false
		for _, problem := range problems {
			if strings.Contains(problem, fragment) {
				found = true
			}
		}
		if !found {
			t.Errorf("expected a problem mentioning %q, got %v", fragment, problems)
		}
	}
}

func TestValidateRepoNoManifest(t *testing.T) {
	if _, _, err := validateRepo(t.TempDir()); err == nil {
		t.Fatal("expected an error for a directory without konfig.hcl")
	}
}
