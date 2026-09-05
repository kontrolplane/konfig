package config

import "testing"

func TestParseHCL(t *testing.T) {

	document := []byte(`
file "motd" {
  path    = "/etc/motd"
  content = "welcome\n"
  mode    = "0644"
  owner   = "root"
}

package "traefik" {
  ensure = "present"
}

service "traefik" {
  ensure = "running"
}
`)

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Files) != 1 {
		t.Fatalf("got %d files, want 1", len(state.Files))
	}
	file := state.Files[0]
	if file.Name != "motd" || file.Path != "/etc/motd" || file.Content != "welcome\n" || file.Mode != "0644" || file.Owner != "root" {
		t.Errorf("unexpected file: %+v", file)
	}

	if len(state.Packages) != 1 || state.Packages[0].Name != "traefik" || state.Packages[0].Ensure != "present" {
		t.Errorf("unexpected packages: %+v", state.Packages)
	}
	if len(state.Services) != 1 || state.Services[0].Name != "traefik" || state.Services[0].Ensure != "running" {
		t.Errorf("unexpected services: %+v", state.Services)
	}
}

// HCL-native interpolation: facts and value are exposed as variables.
func TestParseHCLVariables(t *testing.T) {

	document := []byte(`
file "motd" {
  path    = "/etc/motd"
  content = "host ${hostname} (${os}) in ${value.env}"
}
`)
	vars := map[string]any{
		"hostname": "node-1",
		"os":       "linux",
		"value":    map[string]string{"env": "prod"},
	}

	state, err := Parse(document, vars)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if state.Files[0].Content != "host node-1 (linux) in prod" {
		t.Errorf("content = %q, want %q", state.Files[0].Content, "host node-1 (linux) in prod")
	}
}

// Multiline file content via an HCL heredoc, with indentation stripped by the
// `<<-` form and `${...}` interpolation applied inside it.
func TestParseHeredocContent(t *testing.T) {

	document := []byte("file \"motd\" {\n" +
		"  path    = \"/etc/motd\"\n" +
		"  content = <<-EOT\n" +
		"    welcome to ${hostname}\n" +
		"    line two\n" +
		"  EOT\n" +
		"}\n")

	state, err := Parse(document, map[string]any{"hostname": "node-1"})
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if got, want := state.Files[0].Content, "welcome to node-1\nline two\n"; got != want {
		t.Fatalf("content = %q, want %q", got, want)
	}
}

func TestParseFileSource(t *testing.T) {

	document := []byte(`
file "motd" {
  path   = "/etc/motd"
  source = "konfig://motd"
}
`)

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if len(state.Files) != 1 || state.Files[0].Source != "konfig://motd" {
		t.Fatalf("source not parsed: %+v", state.Files)
	}
}

func TestParseHCLCommand(t *testing.T) {

	document := []byte(`
command "bootstrap" {
  run     = "/opt/bootstrap.sh"
  creates = "/opt/.bootstrapped"
  unless  = "test -f /opt/skip"
  require = ["package.git"]
}
`)

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Commands) != 1 {
		t.Fatalf("got %d commands, want 1", len(state.Commands))
	}
	command := state.Commands[0]
	if command.Name != "bootstrap" || command.Run != "/opt/bootstrap.sh" || command.Creates != "/opt/.bootstrapped" || command.Unless != "test -f /opt/skip" {
		t.Errorf("unexpected command: %+v", command)
	}
	if len(command.Require) != 1 || command.Require[0] != "package.git" {
		t.Errorf("command require = %v, want [package.git]", command.Require)
	}
}

func TestParseCommandMissingRun(t *testing.T) {

	document := []byte("cmd \"broken\" {\n  run = \"\"\n}\n")

	if _, err := Parse(document, nil); err == nil {
		t.Error("Parse of cmd with empty run = nil error, want error")
	}
}

func TestParsePhase3Resources(t *testing.T) {

	document := []byte(`
file "data" {
  path    = "/srv/data"
  ensure  = "directory"
  mode    = "0750"
  recurse = true
}

file "link" {
  path    = "/usr/local/bin/app"
  ensure  = "symlink"
  content = "/opt/app/bin/app"
}

user "deploy" {
  ensure          = "present"
  shell           = "/bin/bash"
  authorized_keys = ["ssh-ed25519 AAAA deploy@konfig"]
}

group "deploy" {}

cron "backup" {
  schedule = "0 3 * * *"
  command  = "/opt/backup.sh"
}

git "app" {
  repository = "https://example.com/app.git"
  path = "/opt/app"
  revision = "main"
}

archive "release" {
  source  = "https://example.com/app.tar.gz"
  path    = "/opt/app"
  sha256  = "deadbeef"
  creates = "/opt/app/VERSION"
}

sysctl "net.ipv4.ip_forward" {
  value   = "1"
  persist = true
}

mount "/mnt/data" {
  device  = "/dev/sdb1"
  fs_type = "ext4"
  persist = true
}

kernel_module "br_netfilter" {}

line_in_file "hosts" {
  path = "/etc/hosts"
  line = "10.0.0.1 db"
}

block_in_file "sshd" {
  path  = "/etc/ssh/sshd_config.d/konfig.conf"
  block = "PermitRootLogin no"
}
`)

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Files) != 2 {
		t.Fatalf("got %d files, want 2", len(state.Files))
	}
	if state.Files[0].Ensure != "directory" || !state.Files[0].Recurse || state.Files[0].Mode != "0750" {
		t.Errorf("unexpected directory file: %+v", state.Files[0])
	}
	if state.Files[1].Ensure != "symlink" || state.Files[1].Content != "/opt/app/bin/app" {
		t.Errorf("unexpected symlink file: %+v", state.Files[1])
	}
	if len(state.Users) != 1 || state.Users[0].Shell != "/bin/bash" || len(state.Users[0].AuthorizedKeys) != 1 {
		t.Errorf("unexpected users: %+v", state.Users)
	}
	if len(state.Groups) != 1 || state.Groups[0].Ensure != "present" {
		t.Errorf("unexpected groups (ensure should default present): %+v", state.Groups)
	}
	if len(state.Crons) != 1 || state.Crons[0].Schedule != "0 3 * * *" || state.Crons[0].Command != "/opt/backup.sh" {
		t.Errorf("unexpected crons: %+v", state.Crons)
	}
	if len(state.Gits) != 1 || state.Gits[0].Revision != "main" {
		t.Errorf("unexpected gits: %+v", state.Gits)
	}
	if len(state.Archives) != 1 || state.Archives[0].Sha256 != "deadbeef" || state.Archives[0].Creates != "/opt/app/VERSION" {
		t.Errorf("unexpected archives: %+v", state.Archives)
	}
	if len(state.Sysctls) != 1 || state.Sysctls[0].Value != "1" || !state.Sysctls[0].Persist {
		t.Errorf("unexpected sysctls: %+v", state.Sysctls)
	}
	if len(state.Mounts) != 1 || state.Mounts[0].Device != "/dev/sdb1" || state.Mounts[0].Ensure != "mounted" || !state.Mounts[0].Persist {
		t.Errorf("unexpected mounts (ensure should default mounted): %+v", state.Mounts)
	}
	if len(state.KernelModules) != 1 || state.KernelModules[0].Ensure != "present" {
		t.Errorf("unexpected kernel modules: %+v", state.KernelModules)
	}
	if len(state.Lines) != 1 || state.Lines[0].Line != "10.0.0.1 db" {
		t.Errorf("unexpected lines: %+v", state.Lines)
	}
	if len(state.Blocks) != 1 || state.Blocks[0].Block != "PermitRootLogin no" {
		t.Errorf("unexpected blocks: %+v", state.Blocks)
	}
}

func TestParseValidation(t *testing.T) {

	cases := map[string]string{
		"missing path":          `file "f" { content = "x" }`,
		"symlink needs content": `file "l" { path = "/a" ensure = "symlink" }`,
		"bad file ensure":       `file "f" { path = "/a" ensure = "bogus" }`,
		"bad package ensure":    `package "p" { ensure = "maybe" }`,
		"version on a removal":  `package "p" { ensure = "absent" version = "1.2.3" }`,
		"git needs repo":        `git "g" { path = "/opt/x" }`,
		"cron needs schedule":   `cron "c" { command = "/x" }`,
		"bad mount ensure":      `mount "/m" { device = "/dev/x" ensure = "weird" }`,
		"line needs a line":     `line_in_file "l" { path = "/a" line = "" }`,
		"beacon bad type":       `beacon "b" { type = "bogus" }`,
		"beacon file no path":   `beacon "b" { type = "file" }`,
		"beacon svc no service": `beacon "b" { type = "service" }`,
		"beacon disk no mount":  `beacon "b" { type = "disk" threshold = 90 }`,
		"beacon disk bad thr":   `beacon "b" { type = "disk" mount_point = "/" threshold = 0 }`,
	}

	for name, document := range cases {
		if _, err := Parse([]byte(document), nil); err == nil {
			t.Errorf("%s: Parse succeeded, want validation error", name)
		}
	}
}

func TestParseBeacons(t *testing.T) {

	document := []byte(`
beacon "traefik-down" {
  type     = "service"
  service  = "traefik"
  interval = 1
}

beacon "config-changed" {
  type = "file"
  path = "/etc/traefik/traefik.yml"
}

beacon "root-disk" {
  type       = "disk"
  mount_point = "/"
  threshold  = 90
}
`)

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Beacons) != 3 {
		t.Fatalf("got %d beacons, want 3", len(state.Beacons))
	}
	if state.IsEmpty() {
		t.Error("a state with beacons must not be empty (or it would never dispatch)")
	}

	service := state.Beacons[0]
	if service.Type != "service" || service.Service != "traefik" || service.Interval != 1 {
		t.Errorf("unexpected service beacon: %+v", service)
	}
	disk := state.Beacons[2]
	if disk.Type != "disk" || disk.MountPoint != "/" || disk.Threshold != 90 {
		t.Errorf("unexpected disk beacon: %+v", disk)
	}
}

func TestParseRequisites(t *testing.T) {

	document := []byte(`
package "traefik" {
  ensure = "present"
}

file "traefik-config" {
  path    = "/etc/traefik/traefik.yml"
  content = "log:\n  level: INFO"
  require = ["package.traefik"]
}

service "traefik" {
  ensure = "running"
  watch  = ["file.traefik-config"]
}
`)

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Files[0].Require) != 1 || state.Files[0].Require[0] != "package.traefik" {
		t.Errorf("file require = %v, want [package.traefik]", state.Files[0].Require)
	}
	if len(state.Services[0].Watch) != 1 || state.Services[0].Watch[0] != "file.traefik-config" {
		t.Errorf("service watch = %v, want [file.traefik-config]", state.Services[0].Watch)
	}
}

func TestParseHCLPackageEnsureDefaults(t *testing.T) {

	document := []byte("package \"curl\" {}\nservice \"cron\" {}\n")

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if state.Packages[0].Ensure != "present" {
		t.Errorf("package ensure default = %q, want present", state.Packages[0].Ensure)
	}
	if state.Services[0].Ensure != "running" {
		t.Errorf("service ensure default = %q, want running", state.Services[0].Ensure)
	}
}

// The fields that make a directive replaceable in place must survive parsing: if
// they are dropped, `line_in_file` falls back to appending and a document that
// declares "PermitRootLogin no" leaves the host permitting root login.
//
// A removal expressed by pattern alone declares no line of its own.
func TestParseLineInFileMatching(t *testing.T) {

	document := []byte(`
line_in_file "permit_root_login" {
  path   = "/etc/ssh/sshd_config"
  line   = "PermitRootLogin no"
  regexp = "^\\s*#?\\s*PermitRootLogin"
  after  = "^# Authentication"
}

line_in_file "drop_legacy" {
  path   = "/etc/ssh/sshd_config"
  regexp = "^UsePrivilegeSeparation"
  ensure = "absent"
}

git "app" {
  repository  = "https://example.com/app.git"
  path        = "/opt/app"
  revision    = "v1.4.0"
  force_reset = true
}
`)

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Lines) != 2 {
		t.Fatalf("got %d line_in_file resources, want 2", len(state.Lines))
	}
	if state.Lines[0].Regexp != `^\s*#?\s*PermitRootLogin` || state.Lines[0].After != "^# Authentication" {
		t.Errorf("unexpected line matching fields: %+v", state.Lines[0])
	}
	if state.Lines[1].Line != "" || state.Lines[1].Ensure != "absent" {
		t.Errorf("unexpected pattern-only removal: %+v", state.Lines[1])
	}
	if len(state.Gits) != 1 || !state.Gits[0].ForceReset {
		t.Errorf("unexpected gits: %+v", state.Gits)
	}
}

// A pattern typo has to fail at author time. Left to the agent it fails on every
// host in the fleet at converge time instead, once per drift tick.
func TestParseLineInFileValidation(t *testing.T) {

	cases := map[string]string{
		"invalid regexp":       `line_in_file "l" { path = "/a" line = "x" regexp = "([" }`,
		"invalid after":        `line_in_file "l" { path = "/a" line = "x" after = "([" }`,
		"invalid before":       `line_in_file "l" { path = "/a" line = "x" before = "([" }`,
		"two insert anchors":   `line_in_file "l" { path = "/a" line = "x" after = "^a" before = "^b" }`,
		"present needs a line": `line_in_file "l" { path = "/a" regexp = "^x" }`,
	}

	for name, document := range cases {
		if _, err := Parse([]byte(document), nil); err == nil {
			t.Errorf("%s: Parse succeeded, want validation error", name)
		}
	}
}

// A pinned package and an explicitly enabled service have to survive parsing: a
// dropped version silently installs whatever the mirror offers, and a dropped
// `enabled` reverts to deriving boot persistence from ensure, which is the state
// this field exists to be able to override.
// The three cases are running but deliberately not persisted, enabled but not
// started, and nothing declared at all - derived from ensure, and marked as
// derived.
func TestParsePackageVersionAndServiceEnabled(t *testing.T) {

	document := []byte(`
package "nginx" {
  version = "1.24.0-1~deb12u1"
}

service "nginx" {
  ensure  = "running"
  enabled = false
}

service "socket-activated" {
  ensure  = "stopped"
  enabled = true
}

service "plain" {}
`)

	state, err := Parse(document, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if got := state.Packages[0].Version; got != "1.24.0-1~deb12u1" {
		t.Errorf("package version = %q, want the declared pin", got)
	}

	want, declared := state.Services[0].BootPersistent()
	if want || !declared {
		t.Errorf("nginx BootPersistent() = (%v, %v), want (false, true)", want, declared)
	}
	want, declared = state.Services[1].BootPersistent()
	if !want || !declared {
		t.Errorf("socket-activated BootPersistent() = (%v, %v), want (true, true)", want, declared)
	}
	want, declared = state.Services[2].BootPersistent()
	if !want || declared {
		t.Errorf("plain BootPersistent() = (%v, %v), want (true, false)", want, declared)
	}
	if state.Services[2].Enabled != nil {
		t.Error("an undeclared enabled must stay nil, not default to a boolean")
	}
}

// The two kinds the resource-kind registry was sequenced before, parsed end to
// end: the registry removed the mechanical tax, but the HCL block, the
// conversion and the validation are the genuinely per-kind work that remains, and
// this is what checks they were all done.
// Ensure defaults to present, like every other present/absent kind. An
// undeclared policy field is nil rather than false: the accessors are what turn
// that into "on", and a bool would have made unset indistinguishable from
// explicitly off. The reference form has to resolve for the new kinds too,
// which is what the registry-driven reference list buys - `require =
// [pkgrepo.docker]` is a parse error rather than a dangling id if the kind is
// not referenceable.
func TestParsePkgRepoAndSystemdUnit(t *testing.T) {

	document := `
pkgrepo "docker" {
  uri        = "https://download.docker.com/linux/debian"
  suites     = ["bookworm"]
  components = ["stable"]
  key        = "-----BEGIN PGP PUBLIC KEY BLOCK-----"
}

pkgrepo "internal" {
  uri       = "https://packages.example.test/rpm"
  gpg_check = false
  enabled   = false
  refresh   = false
}

systemd_unit "myapp" {
  content = "[Unit]\nDescription=myapp\n"
  enabled = true
  state   = "started"
  require = [pkgrepo.docker]
}

systemd_unit "backup.timer" {
  content = "[Timer]\nOnCalendar=daily\n"
  enabled = true
}
`

	state, err := parseHCL([]byte(document), nil)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}

	if len(state.PkgRepos) != 2 {
		t.Fatalf("got %d pkgrepo resources, want 2", len(state.PkgRepos))
	}
	docker := state.PkgRepos[0]
	if docker.URI != "https://download.docker.com/linux/debian" {
		t.Errorf("uri is %q", docker.URI)
	}
	if len(docker.Suites) != 1 || docker.Suites[0] != "bookworm" {
		t.Errorf("suites are %v", docker.Suites)
	}
	if docker.Ensure != "present" {
		t.Errorf("ensure defaulted to %q", docker.Ensure)
	}
	if docker.GPGCheck != nil || docker.Enabled != nil || docker.Refresh != nil {
		t.Error("an undeclared policy field parsed as a value rather than as unset")
	}

	internal := state.PkgRepos[1]
	if internal.Checked() || internal.Active() || internal.Refreshes() {
		t.Error("explicitly disabled policy fields read as on")
	}

	if len(state.SystemdUnits) != 2 {
		t.Fatalf("got %d systemd_unit resources, want 2", len(state.SystemdUnits))
	}
	if state.SystemdUnits[0].UnitName() != "myapp.service" {
		t.Errorf("bare name resolved to %q", state.SystemdUnits[0].UnitName())
	}
	if state.SystemdUnits[1].UnitName() != "backup.timer" {
		t.Errorf("timer name resolved to %q", state.SystemdUnits[1].UnitName())
	}
	if len(state.SystemdUnits[0].Require) != 1 || state.SystemdUnits[0].Require[0] != "pkgrepo.docker" {
		t.Errorf("require resolved to %v", state.SystemdUnits[0].Require)
	}
}

// The author-time refusals. Each of these fails the whole fleet at converge time
// if it reaches a host, which is why they are caught by `konfig validate` in the
// pull request instead.
//
// The inverse: opting out of verification deliberately is allowed, so the
// key check cannot simply demand a key on every repository.
func TestPkgRepoAndSystemdUnitValidation(t *testing.T) {

	cases := map[string]string{
		"repo needs a uri": `
pkgrepo "r" {
  gpg_check = false
}`,
		"repo needs a key": `
pkgrepo "r" {
  uri = "https://example.test"
}`,
		"repo cannot take two key sources": `
pkgrepo "r" {
  uri     = "https://example.test"
  key     = "k"
  key_url = "https://example.test/k"
}`,
		"repo name must be a filename": `
pkgrepo "../escape" {
  uri       = "https://example.test"
  gpg_check = false
}`,
		"unit state is one of two words": `
systemd_unit "u" {
  content = "x"
  state   = "running"
}`,
		"unit must declare something": `
systemd_unit "u" {
}`,
	}

	for name, document := range cases {
		if _, err := Parse([]byte(document), nil); err == nil {
			t.Errorf("%s: expected an error, got none", name)
		}
	}

	deliberate := `
pkgrepo "r" {
  uri       = "https://example.test"
  gpg_check = false
}`
	if _, err := Parse([]byte(deliberate), nil); err != nil {
		t.Errorf("a deliberately unverified repository was refused: %v", err)
	}
}
