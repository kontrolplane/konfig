package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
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

// A name that is not a bare identifier (a mount is labelled by its mount point)
// is still reachable, with index syntax.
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

// Every kind that accepts a guard must actually carry it into the state.
//
// The failure this pins is silent in both directions a reader would check: the
// HCL parses, `konfig validate` passes, and the resource then converges with no
// guard at all - so a `command` runs on every converge and a rollback handler
// never fires. It has happened twice for two different reasons. types.Command
// re-declared creates/unless/only_if at depth zero, which shadowed the embedded
// Requisites the runner reads; and the `user` decoder was the one of sixteen
// that hand-built its Requisites rather than calling requisitesOf, dropping
// on_fail, creates, unless and only_if on the floor.
//
// Table-driven over the registry rather than over a list written here, so a new
// kind is covered by existing.
func TestEveryKindCarriesItsGuardsIntoTheState(t *testing.T) {

	// One minimal document per kind, with all four guard-ish requisites set.
	// The values are deliberately distinct so a field copied from the wrong
	// source shows up as a wrong value rather than as a pass.
	const guards = `
  on_fail = ["command.rollback"]
  creates = "/var/lib/konfig/stamp"
  unless  = "test -f /var/lib/konfig/stamp"
  only_if = "test -d /var/lib/konfig"
`

	documents := map[string]string{
		"file":          `file "f" {` + "\n  path = \"/etc/f\"\n  content = \"x\"\n" + guards + `}`,
		"package":       `package "p" {` + "\n  ensure = \"present\"\n" + guards + `}`,
		"service":       `service "s" {` + "\n  ensure = \"running\"\n" + guards + `}`,
		"command":       `command "c" {` + "\n  run = \"true\"\n" + guards + `}`,
		"user":          `user "u" {` + "\n  ensure = \"present\"\n" + guards + `}`,
		"group":         `group "g" {` + "\n  ensure = \"present\"\n" + guards + `}`,
		"cron":          `cron "cr" {` + "\n  command = \"true\"\n  schedule = \"* * * * *\"\n" + guards + `}`,
		"git":           `git "gi" {` + "\n  repository = \"https://example.com/r.git\"\n  path = \"/srv/r\"\n" + guards + `}`,
		"sysctl":        `sysctl "sy" {` + "\n  value = \"1\"\n" + guards + `}`,
		"mount":         `mount "/srv/m" {` + "\n  device = \"/dev/sdb1\"\n  fs_type = \"ext4\"\n" + guards + `}`,
		"kernel_module": `kernel_module "km" {` + "\n  ensure = \"present\"\n" + guards + `}`,
		"line_in_file":  `line_in_file "li" {` + "\n  path = \"/etc/f\"\n  line = \"x\"\n" + guards + `}`,
		"block_in_file": `block_in_file "bl" {` + "\n  path = \"/etc/f\"\n  block = \"x\"\n" + guards + `}`,
		"pkgrepo":       `pkgrepo "pr" {` + "\n  uri = \"https://example.com/deb\"\n  gpg_check = false\n" + guards + `}`,
		"systemd_unit":  `systemd_unit "su" {` + "\n  content = \"[Unit]\"\n" + guards + `}`,
	}

	for _, kind := range types.Kinds {
		document, covered := documents[kind.Name]
		if !covered {
			// `archive` carries its own `creates`, which guards extraction
			// specifically rather than being the hoisted pair the runner reads,
			// so it is exercised by its own tests instead.
			if kind.Name == "archive" {
				continue
			}
			t.Errorf("kind %q has no fixture here; add one so its guards are covered", kind.Name)
			continue
		}

		t.Run(kind.Name, func(t *testing.T) {
			state, err := Parse([]byte(document+"\n"), nil)
			if err != nil {
				t.Fatalf("parsing the %s fixture: %v", kind.Name, err)
			}

			resources := kind.List(&state)
			if len(resources) != 1 {
				t.Fatalf("the %s fixture produced %d resources, want 1", kind.Name, len(resources))
			}

			requisites := resources[0].Reqs()
			if got := requisites.Creates; got != "/var/lib/konfig/stamp" {
				t.Errorf("creates = %q, want it carried through: the resource would run on every converge", got)
			}
			if got := requisites.Unless; got != "test -f /var/lib/konfig/stamp" {
				t.Errorf("unless = %q, want it carried through", got)
			}
			if got := requisites.OnlyIf; got != "test -d /var/lib/konfig" {
				t.Errorf("only_if = %q, want it carried through", got)
			}
			if len(requisites.OnFail) != 1 || requisites.OnFail[0] != "command.rollback" {
				t.Errorf("on_fail = %v, want it carried through: the handler would never fire", requisites.OnFail)
			}
		})
	}
}
