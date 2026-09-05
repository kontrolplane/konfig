package cli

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

// The two include-argument mistakes that converge silently: a parameter with no
// default that no argument supplies (renders empty on the host) and an argument
// the module does not declare (dropped). A parameter that declares an empty
// default is neither: it says empty is the intended value.
// The fixture covers all four cases: zone is declared, required and never
// passed; protocol is passed but is not a parameter of the module; udp_ports
// declares an empty default and so is optional, drawing no complaint; and
// tcp_ports is required and supplied.
func TestValidateRepoIncludeArguments(t *testing.T) {

	dir := writeRepo(t, map[string]string{
		"konfig.hcl": `
profile "database" {
  document = "profiles/database.hcl"
  include "firewall" {
    args = { tcp_ports = "22,5432", protocol = "tcp" }
  }
}

module "firewall" {
  document = "modules/firewall.hcl"
  parameter "tcp_ports" {}
  parameter "udp_ports" { default = "" }
  parameter "zone" {}
}
`,
		"profiles/database.hcl": `package "postgresql" { ensure = "present" }`,
		"modules/firewall.hcl": `
file "fw" {
  path    = "/etc/fw.conf"
  content = "tcp=${params.tcp_ports} udp=${params.udp_ports} zone=${params.zone}"
}
`,
	})

	_, problems, err := validateRepo(dir)
	if err != nil {
		t.Fatalf("validateRepo failed: %v", err)
	}

	joined := strings.Join(problems, "\n")
	if !strings.Contains(joined, `without "zone"`) {
		t.Errorf("expected a problem for the unsupplied required parameter, got %v", problems)
	}
	if !strings.Contains(joined, `passes "protocol"`) {
		t.Errorf("expected a problem for the unknown argument, got %v", problems)
	}
	if strings.Contains(joined, "udp_ports") {
		t.Errorf("a parameter defaulting to empty is optional and must not be reported: %v", problems)
	}
	if strings.Contains(joined, "tcp_ports") {
		t.Errorf("a supplied parameter must not be reported: %v", problems)
	}
	if len(problems) != 2 {
		t.Errorf("expected exactly the two problems, got %v", problems)
	}
}

// A reactor pattern konfig never emits is the quietest way to write dead config:
// it parses, syncs, matches nothing and never fires. The example config repo
// carried `beacon.disk_low` for as long as it existed - the beacon emits
// `disk_high` - so its demonstration of the run and webhook actions was dead.
//
// A reactor that names a real event, and one that matches a whole category
// with no event, are both legal. The message points at where the event does
// live, since the usual cause is the right event under the wrong category.
func TestValidateRepoRejectsUnreachableReactors(t *testing.T) {

	dir := writeRepo(t, map[string]string{
		"konfig.hcl": `
reactor "disk-typo" {
  category = "beacon"
  event    = "disk_low"
  action   = "converge"
}

reactor "wrong-category" {
  category = "agent"
  event    = "service_down"
  action   = "converge"
}

reactor "invented-category" {
  category = "alarms"
  event    = "loud"
  action   = "converge"
}

reactor "bad-function" {
  category = "beacon"
  event    = "service_down"
  action   = "run"
  function = "restart"
}

reactor "fine" {
  category = "beacon"
  event    = "service_down"
  action   = "run"
  function = "service"
  args     = { name = "nginx", action = "restart" }
}

reactor "whole-category" {
  category = "config"
  action   = "webhook"
  webhook_url = "https://example.com/hook"
}
`,
	})

	_, problems, err := validateRepo(dir)
	if err != nil {
		t.Fatalf("validateRepo failed: %v", err)
	}
	joined := strings.Join(problems, "\n")

	for _, want := range []string{"disk-typo", "wrong-category", "invented-category", "bad-function"} {
		if !strings.Contains(joined, want) {
			t.Errorf("expected a problem for reactor %q, got %v", want, problems)
		}
	}
	for _, unwanted := range []string{"fine", "whole-category"} {
		if strings.Contains(joined, unwanted) {
			t.Errorf("reactor %q is valid but was reported: %v", unwanted, problems)
		}
	}
	if !strings.Contains(joined, "service_down is emitted by beacon") {
		t.Errorf("the wrong-category problem should name the category that emits it: %v", problems)
	}
}

// A beacon of a type no agent watches would converge and then do nothing. The
// parser already refuses one, so validate reports it as a parse failure rather
// than needing a check of its own; this pins that it is caught at all, which is
// what the reactor checks above rely on.
func TestValidateRepoRejectsUnknownBeaconTypes(t *testing.T) {

	dir := writeRepo(t, map[string]string{
		"konfig.hcl": `
profile "watchers" {
  document = "profiles/watchers.hcl"
}
`,
		"profiles/watchers.hcl": `
beacon "root_disk" {
  type        = "disk"
  mount_point = "/"
  threshold   = 85
}

beacon "cpu" {
  type = "cpu"
}
`,
	})

	_, problems, err := validateRepo(dir)
	if err != nil {
		t.Fatalf("validateRepo failed: %v", err)
	}
	joined := strings.Join(problems, "\n")

	if !strings.Contains(joined, `beacon "cpu" has invalid type "cpu"`) {
		t.Errorf("expected a problem for the unknown beacon type, got %v", problems)
	}
	if strings.Contains(joined, "root_disk") {
		t.Errorf("a valid disk beacon was reported: %v", problems)
	}
}

func TestValidateRepoNoManifest(t *testing.T) {
	if _, _, err := validateRepo(t.TempDir()); err == nil {
		t.Fatal("expected an error for a directory without konfig.hcl")
	}
}

// The naming convention - underscores for the names konfig owns - is the one
// rule `konfig fmt` cannot enforce, since a formatter re-spaces tokens and does
// not rename labels. It warns rather than fails: a repo migrated from salt is
// full of dashes on day one, and failing there would make validate unadoptable
// exactly when it is most useful.
//
// A warning is not a problem: the repo is still valid. The host owns these
// names: ca-certificates and systemd-resolved are spelled the way the OS
// spells them, and "fixing" them would break the resource.
func TestValidateWarnsOnDashedKonfigOwnedNames(t *testing.T) {

	dir := writeRepo(t, map[string]string{
		"konfig.hcl": `
profile "web" {
  document = "profiles/web.hcl"
}
`,
		"profiles/web.hcl": `
file "traefik-config" {
  path    = "/etc/traefik/traefik.yml"
  content = "log:\n  level: INFO\n"
}

file "app_dir" {
  path   = "/opt/app"
  ensure = "directory"
}

package "ca-certificates" {
  ensure = "present"
}

service "systemd-resolved" {
  ensure = "running"
}
`,
	})

	summary, problems, warnings, err := validateRepoWithWarnings(dir)
	if err != nil {
		t.Fatalf("validateRepoWithWarnings failed: %v", err)
	}

	if len(problems) != 0 {
		t.Errorf("a naming warning must not fail the run: %v", problems)
	}
	if summary == "" {
		t.Error("expected a summary for a repo that validates")
	}

	joined := strings.Join(warnings, "\n")
	if !strings.Contains(joined, "file.traefik-config") {
		t.Errorf("expected a warning for the dashed file name: %v", warnings)
	}
	for _, unwanted := range []string{"ca-certificates", "systemd-resolved", "app_dir"} {
		if strings.Contains(joined, unwanted) {
			t.Errorf("%q must not be warned about: %v", unwanted, warnings)
		}
	}
}
