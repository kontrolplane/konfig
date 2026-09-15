package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestParseManifest checks the document path is resolved to the referenced
// file's body.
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
		len(manifest.Modules[0].Parameters) != 1 || manifest.Modules[0].Parameters[0].Value() != "80" {
		t.Errorf("unexpected modules: %+v", manifest.Modules)
	}
}

// TestParseManifestRuntimeObjects covers the runtime objects a manifest
// declares.
//
// A step with no wait block must have no gate at all rather than an empty one,
// because an empty gate is a wait with no definition of healthy: it can only
// pass instantly or hang. For an ssh host, defaults fill in when address is the
// only field.
func TestParseManifestRuntimeObjects(t *testing.T) {

	dir := t.TempDir()
	write(t, dir, ManifestFile, `
reactor "self-heal" {
  category = "beacon"
  event    = "service_down"
  action   = "converge"
}

orchestration "rolling-deploy" {
  step "migrate" {
    function = "converge"
    requirement {
      fact     = "role"
      operator = "equals"
      value    = "database"
    }
  }
  step "restart" {
    function = "converge"
    batch    = "25%"
    require  = ["migrate"]
    wait {
      for     = "converged"
      timeout = "10m"
    }
  }
}

schedule "nightly-converge" {
  cron     = "0 3 * * *"
  function = "converge"
}

schedule "weekly-deploy" {
  cron          = "0 4 * * 0"
  orchestration = "rolling-deploy"
}

ssh_host "legacy-db" {
  address = "10.0.0.9"
  user    = "admin"
  port    = 2222
  facts   = { role = "database", environment = "production" }
}

ssh_host "appliance" {
  address = "10.0.0.10"
}
`)

	manifest, found, err := ParseManifest(dir)
	if err != nil || !found {
		t.Fatalf("ParseManifest: found=%v err=%v", found, err)
	}

	if len(manifest.Reactors) != 1 {
		t.Fatalf("got %d reactors, want 1", len(manifest.Reactors))
	}
	reactor := manifest.Reactors[0]
	if reactor.Name != "self-heal" || reactor.Category != "beacon" || reactor.Event != "service_down" || reactor.Action != "converge" {
		t.Errorf("unexpected reactor: %+v", reactor)
	}
	if reactor.Args == nil {
		t.Error("reactor args should normalise to an empty map, not nil")
	}

	if len(manifest.Orchestrations) != 1 {
		t.Fatalf("got %d orchestrations, want 1", len(manifest.Orchestrations))
	}
	steps := manifest.Orchestrations[0].Steps
	if len(steps) != 2 || steps[0].Name != "migrate" || steps[1].Batch != "25%" || steps[1].Require[0] != "migrate" {
		t.Errorf("unexpected steps: %+v", steps)
	}
	if steps[0].Args != nil {
		t.Error("absent step args should stay nil")
	}
	if len(steps[0].Selector.Requirements) != 1 || steps[0].Selector.Requirements[0].Value != "database" {
		t.Errorf("unexpected step selector: %+v", steps[0].Selector)
	}

	if _, gated := steps[0].Gate(); gated {
		t.Errorf("a step with no wait block came back gated: %+v", steps[0].Wait)
	}
	gate, gated := steps[1].Gate()
	if !gated || gate.For != "converged" || gate.Timeout != "10m" {
		t.Errorf("unexpected health gate: %+v (gated=%v)", gate, gated)
	}

	if len(manifest.Schedules) != 2 {
		t.Fatalf("got %d schedules, want 2", len(manifest.Schedules))
	}
	run := manifest.Schedules[0]
	if run.Schedule.Kind != "run" || run.Schedule.Target.Function != "converge" || run.Orchestration != "" {
		t.Errorf("unexpected run schedule: %+v", run)
	}
	byName := manifest.Schedules[1]
	if byName.Schedule.Kind != "orchestration" || byName.Orchestration != "rolling-deploy" {
		t.Errorf("unexpected orchestration schedule: %+v", byName)
	}

	if len(manifest.SSHHosts) != 2 {
		t.Fatalf("got %d ssh hosts, want 2", len(manifest.SSHHosts))
	}
	legacy := manifest.SSHHosts[0]
	if legacy.Name != "legacy-db" || legacy.Address != "10.0.0.9" || legacy.User != "admin" || legacy.Port != 2222 {
		t.Errorf("unexpected ssh host: %+v", legacy)
	}
	if legacy.Facts["role"] != "database" || legacy.Facts["environment"] != "production" {
		t.Errorf("unexpected ssh host facts: %+v", legacy.Facts)
	}
	appliance := manifest.SSHHosts[1]
	if appliance.User != "root" || appliance.Port != 22 {
		t.Errorf("ssh host defaults not applied: %+v", appliance)
	}
}

func TestParseManifestRejects(t *testing.T) {

	cases := map[string]string{
		"bad reactor action": `
reactor "r" {
  action = "explode"
}
`,
		"webhook without url": `
reactor "r" {
  action = "webhook"
}
`,
		"schedule with both targets": `
orchestration "o" {
  step "s" {
    function = "converge"
  }
}

schedule "s" {
  cron          = "0 3 * * *"
  function      = "converge"
  orchestration = "o"
}
`,
		"schedule with bad cron": `
schedule "s" {
  cron     = "often"
  function = "converge"
}
`,
		"schedule with unknown orchestration": `
schedule "s" {
  cron          = "0 3 * * *"
  orchestration = "missing"
}
`,
		"step requiring unknown step": `
orchestration "o" {
  step "s" {
    function = "converge"
    require  = ["missing"]
  }
}
`,
		"step waiting for something konfig cannot observe": `
orchestration "o" {
  step "s" {
    function = "reboot"
    wait {
      for = "healthy"
    }
  }
}
`,
		"step with an unreadable wait timeout": `
orchestration "o" {
  step "s" {
    function = "reboot"
    wait {
      for     = "online"
      timeout = "soon"
    }
  }
}
`,
		"step with a wait timeout that would fail at once": `
orchestration "o" {
  step "s" {
    function = "reboot"
    wait {
      for     = "online"
      timeout = "0s"
    }
  }
}
`,
		"step with two health gates": `
orchestration "o" {
  step "s" {
    function = "reboot"
    wait {
      for = "online"
    }
    wait {
      for = "converged"
    }
  }
}
`,
		"duplicate reactor names": `
reactor "r" {
  action = "converge"
}

reactor "r" {
  action = "converge"
}
`,
	}

	for name, manifest := range cases {
		dir := t.TempDir()
		write(t, dir, ManifestFile, manifest)
		if _, _, err := ParseManifest(dir); err == nil {
			t.Errorf("%s: expected a parse error", name)
		}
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

// A parameter that declares `default = ""` is optional and empty; one that
// declares no default at all is required. The two render the same, so the
// difference only survives if it is carried all the way to the console and to
// konfig validate, which is where an operator is told about it.
//
// The console reads these over the wire, so the distinction has to survive
// encoding: omitempty must drop only an absent default, never an empty one.
func TestParseManifestParameterDefaults(t *testing.T) {

	dir := t.TempDir()
	write(t, dir, "modules/firewall.hcl", `file "f" { path = "/tmp/f" content = "x" }`)
	write(t, dir, ManifestFile, `
module "firewall" {
  document = "modules/firewall.hcl"
  parameter "tcp_ports" { default = "22" }
  parameter "udp_ports" { default = "" }
  parameter "zone" {}
}
`)

	manifest, _, err := ParseManifest(dir)
	if err != nil {
		t.Fatal(err)
	}

	parameters := map[string]types.ModuleParameter{}
	for _, p := range manifest.Modules[0].Parameters {
		parameters[p.Name] = p
	}

	if p := parameters["tcp_ports"]; p.Required() || p.Value() != "22" {
		t.Errorf("tcp_ports: required=%v value=%q, want optional and %q", p.Required(), p.Value(), "22")
	}
	if p := parameters["udp_ports"]; p.Required() || p.Value() != "" {
		t.Errorf("udp_ports declares an empty default, so it is optional: required=%v value=%q", p.Required(), p.Value())
	}
	if p := parameters["zone"]; !p.Required() {
		t.Errorf("zone declares no default, so an include must supply it: required=%v", p.Required())
	}

	wire, err := json.Marshal(manifest.Modules[0].Parameters)
	if err != nil {
		t.Fatal(err)
	}
	want := `[{"name":"tcp_ports","default":"22"},{"name":"udp_ports","default":""},{"name":"zone"}]`
	if string(wire) != want {
		t.Errorf("parameters on the wire:\n got %s\nwant %s", wire, want)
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

// A manifest hands back profiles and values in the order the database would, so
// a plan and a converge merge them the same way.
//
// The merge is last-wins in slice order. A dispatch reads profiles `ORDER BY
// priority ASC, name ASC`; a plan reads the manifest, which appended them in
// konfig.hcl declaration order. Wherever two matching profiles declared the same
// resource id and the declaration order differed from priority order, the plan
// reported a change that would not happen, or missed one that would - the one
// place the "a plan uses the exact converge code path" guarantee leaked, because
// the code was shared and the input ordering was not.
//
// Declared here deliberately backwards: highest priority first, and within one
// priority, reverse alphabetical.
func TestAManifestOrdersProfilesAndValuesLikeTheDatabase(t *testing.T) {

	dir := t.TempDir()
	write(t, dir, "profiles/a.hcl", `package "a" {
  ensure = "present"
}
`)
	write(t, dir, ManifestFile, `
profile "zulu" {
  priority = 20
  document = "profiles/a.hcl"
}

profile "beta" {
  priority = 5
  document = "profiles/a.hcl"
}

profile "alpha" {
  priority = 5
  document = "profiles/a.hcl"
}

value "zulu" {
  priority = 20
  data     = { env = "prod" }
}

value "alpha" {
  priority = 5
  data     = { env = "dev" }
}
`)

	manifest, _, err := ParseManifest(dir)
	if err != nil {
		t.Fatalf("ParseManifest failed: %v", err)
	}

	profiles := []string{}
	for _, profile := range manifest.Profiles {
		profiles = append(profiles, profile.Name)
	}
	if want := []string{"alpha", "beta", "zulu"}; !equalStrings(profiles, want) {
		t.Errorf("profiles = %v, want %v: priority ascending, then name, as the database returns them", profiles, want)
	}

	values := []string{}
	for _, value := range manifest.Values {
		values = append(values, value.Name)
	}
	if want := []string{"alpha", "zulu"}; !equalStrings(values, want) {
		t.Errorf("values = %v, want %v", values, want)
	}
}

func equalStrings(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}
