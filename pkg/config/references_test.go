package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A requisite can name the resource it depends on instead of quoting its id, and
// both forms mean exactly the same thing.
func TestDocumentReferencesMatchTheQuotedForm(t *testing.T) {

	quoted := []byte(`
package "nftables" { ensure = "present" }

file "nftables-ruleset" {
  path    = "/etc/nftables.conf"
  content = "flush ruleset"
  require = ["package.nftables"]
}

service "nftables" {
  ensure  = "running"
  require = ["package.nftables", "file.nftables-ruleset"]
  watch   = ["file.nftables-ruleset"]
}
`)

	referenced := []byte(`
package "nftables" { ensure = "present" }

file "nftables-ruleset" {
  path    = "/etc/nftables.conf"
  content = "flush ruleset"
  require = [package.nftables]
}

service "nftables" {
  ensure  = "running"
  require = [package.nftables, file.nftables-ruleset]
  watch   = [file.nftables-ruleset]
}
`)

	first, err := Parse(quoted, nil)
	if err != nil {
		t.Fatalf("quoted form: %v", err)
	}
	second, err := Parse(referenced, nil)
	if err != nil {
		t.Fatalf("referenced form: %v", err)
	}

	if len(second.Services) != 1 {
		t.Fatalf("expected one service, got %d", len(second.Services))
	}
	want := strings.Join(first.Services[0].Require, ",")
	got := strings.Join(second.Services[0].Require, ",")
	if want != got || want != "package.nftables,file.nftables-ruleset" {
		t.Errorf("require: quoted %q, referenced %q", want, got)
	}
	if strings.Join(second.Services[0].Watch, ",") != "file.nftables-ruleset" {
		t.Errorf("watch: %v", second.Services[0].Watch)
	}
	if strings.Join(second.Files[0].Require, ",") != "package.nftables" {
		t.Errorf("file require: %v", second.Files[0].Require)
	}
}

// A name that is not a bare identifier — a mount is labelled by its mount point
// — is still reachable, with index syntax.
func TestDocumentReferencesIndexSyntax(t *testing.T) {

	document := []byte(`
kernel_module "nfs" { ensure = "present" }

mount "/srv/backups" {
  device  = "10.0.0.10:/exports/backups"
  fs_type = "nfs4"
  ensure  = "mounted"
  require = [kernel_module.nfs]
}

cron "nightly-backup" {
  ensure   = "present"
  schedule = "30 2 * * *"
  command  = "/opt/operations/bin/backup.sh"
  require  = [mount["/srv/backups"]]
}
`)

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("parsing: %v", err)
	}
	if got := state.Crons[0].Require; len(got) != 1 || got[0] != "mount./srv/backups" {
		t.Errorf("cron require: %v", got)
	}
	if got := state.Mounts[0].Require; len(got) != 1 || got[0] != "kernel_module.nfs" {
		t.Errorf("mount require: %v", got)
	}
}

// Naming a resource that does not exist is a parse error that says so, rather
// than a dangling string discovered when an agent converges.
func TestDocumentReferenceToAnUnknownResourceFails(t *testing.T) {

	document := []byte(`
package "nftables" { ensure = "present" }

service "nftables" {
  ensure  = "running"
  require = [package.nftable]
}
`)

	_, err := Parse(document, nil)
	if err == nil {
		t.Fatal("expected an error for a reference to an undeclared resource")
	}
	if !strings.Contains(err.Error(), "nftable") {
		t.Errorf("the error should name the unknown reference, got: %v", err)
	}
}

// The manifest reads the same way: a schedule can name the orchestration it
// runs.
func TestManifestOrchestrationReference(t *testing.T) {

	dir := t.TempDir()
	document := filepath.Join(dir, "empty.hcl")
	if err := os.WriteFile(document, []byte(`package "curl" { ensure = "present" }`), 0o644); err != nil {
		t.Fatal(err)
	}

	manifest := `
profile "baseline" {
  document = "empty.hcl"
}

orchestration "rolling-deploy" {
  step "converge" {
    function = "converge"
  }
}

schedule "weekly-rollout" {
  cron          = "0 4 * * 0"
  orchestration = orchestration.rolling-deploy
}
`
	if err := os.WriteFile(filepath.Join(dir, ManifestFile), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}

	parsed, found, err := ParseManifest(dir)
	if err != nil || !found {
		t.Fatalf("parsing the manifest: found=%v err=%v", found, err)
	}
	if len(parsed.Schedules) != 1 || parsed.Schedules[0].Orchestration != "rolling-deploy" {
		t.Fatalf("orchestration reference did not resolve: %+v", parsed.Schedules)
	}
}

// And a manifest reference to something undeclared fails at parse time, which is
// the point of writing it as a reference.
func TestManifestReferenceToAnUnknownOrchestrationFails(t *testing.T) {

	dir := t.TempDir()
	manifest := `
orchestration "rolling-deploy" {
  step "converge" {
    function = "converge"
  }
}

schedule "weekly-rollout" {
  cron          = "0 4 * * 0"
  orchestration = orchestration.rolling-deployy
}
`
	if err := os.WriteFile(filepath.Join(dir, ManifestFile), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}

	if _, _, err := ParseManifest(dir); err == nil {
		t.Fatal("expected an error for a reference to an undeclared orchestration")
	}
}
