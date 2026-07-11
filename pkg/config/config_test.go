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

package "nginx" {
  ensure = "present"
}

service "nginx" {
  ensure = "running"
}
`)

	state, err := Parse(document, FormatHCL, nil)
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

	if len(state.Packages) != 1 || state.Packages[0].Name != "nginx" || state.Packages[0].Ensure != "present" {
		t.Errorf("unexpected packages: %+v", state.Packages)
	}
	if len(state.Services) != 1 || state.Services[0].Name != "nginx" || state.Services[0].Ensure != "running" {
		t.Errorf("unexpected services: %+v", state.Services)
	}
}

func TestParseFileSource(t *testing.T) {

	hcl := []byte(`
file "motd" {
  path   = "/etc/motd"
  source = "konfig://motd"
}
`)
	yaml := []byte(`
files:
  motd:
    path: /etc/motd
    source: konfig://motd
`)

	for _, tc := range []struct {
		name     string
		document []byte
		format   string
	}{
		{"hcl", hcl, FormatHCL},
		{"yaml", yaml, FormatYAML},
	} {
		t.Run(tc.name, func(t *testing.T) {
			state, err := Parse(tc.document, tc.format, nil)
			if err != nil {
				t.Fatalf("Parse failed: %v", err)
			}
			if len(state.Files) != 1 || state.Files[0].Source != "konfig://motd" {
				t.Fatalf("source not parsed: %+v", state.Files)
			}
		})
	}
}

func TestParseHCLCommand(t *testing.T) {

	document := []byte(`
cmd "bootstrap" {
  run     = "/opt/bootstrap.sh"
  creates = "/opt/.bootstrapped"
  unless  = "test -f /opt/skip"
  require = ["package.git"]
}
`)

	state, err := Parse(document, FormatHCL, nil)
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

func TestParseYAMLCommand(t *testing.T) {

	document := []byte("commands:\n  bootstrap:\n    run: /opt/bootstrap.sh\n    onlyif: test -d /opt\n")

	state, err := Parse(document, FormatYAML, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Commands) != 1 || state.Commands[0].Run != "/opt/bootstrap.sh" || state.Commands[0].Onlyif != "test -d /opt" {
		t.Errorf("unexpected commands: %+v", state.Commands)
	}
}

func TestParseCommandMissingRun(t *testing.T) {

	document := []byte("cmd \"broken\" {\n  run = \"\"\n}\n")

	if _, err := Parse(document, FormatHCL, nil); err == nil {
		t.Error("Parse of cmd with empty run = nil error, want error")
	}
}

func TestParsePhase3ResourcesHCL(t *testing.T) {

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
  repo = "https://example.com/app.git"
  path = "/opt/app"
  rev  = "main"
}

archive "release" {
  source  = "https://example.com/app.tar.gz"
  path    = "/opt/app"
  sha256  = "deadbeef"
  creates = "/opt/app/VERSION"
}

sysctl "net.ipv4.ip_forward" {
  value = "1"
}

mount "/mnt/data" {
  device = "/dev/sdb1"
  fstype = "ext4"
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

	state, err := Parse(document, FormatHCL, nil)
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
	if len(state.Gits) != 1 || state.Gits[0].Rev != "main" {
		t.Errorf("unexpected gits: %+v", state.Gits)
	}
	if len(state.Archives) != 1 || state.Archives[0].Sha256 != "deadbeef" || state.Archives[0].Creates != "/opt/app/VERSION" {
		t.Errorf("unexpected archives: %+v", state.Archives)
	}
	if len(state.Sysctls) != 1 || state.Sysctls[0].Value != "1" {
		t.Errorf("unexpected sysctls: %+v", state.Sysctls)
	}
	if len(state.Mounts) != 1 || state.Mounts[0].Device != "/dev/sdb1" || state.Mounts[0].Ensure != "mounted" {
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

func TestParsePhase3ResourcesYAML(t *testing.T) {

	document := []byte("users:\n  deploy:\n    ensure: present\n    shell: /bin/bash\ncrons:\n  backup:\n    schedule: \"@daily\"\n    command: /opt/backup.sh\nsysctls:\n  net.ipv4.ip_forward:\n    value: \"1\"\n")

	state, err := Parse(document, FormatYAML, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Users) != 1 || state.Users[0].Name != "deploy" || state.Users[0].Shell != "/bin/bash" {
		t.Errorf("unexpected users: %+v", state.Users)
	}
	if len(state.Crons) != 1 || state.Crons[0].Name != "backup" || state.Crons[0].Schedule != "@daily" {
		t.Errorf("unexpected crons: %+v", state.Crons)
	}
	if len(state.Sysctls) != 1 || state.Sysctls[0].Value != "1" {
		t.Errorf("unexpected sysctls: %+v", state.Sysctls)
	}
}

func TestParsePhase3Validation(t *testing.T) {

	cases := map[string]string{
		"symlink needs content": `file "l" { path = "/a" ensure = "symlink" }`,
		"bad file ensure":       `file "f" { path = "/a" ensure = "bogus" }`,
		"git needs repo":        `git "g" { path = "/opt/x" }`,
		"cron needs schedule":   `cron "c" { command = "/x" }`,
		"bad mount ensure":      `mount "/m" { device = "/dev/x" ensure = "weird" }`,
		"line needs a line":     `line_in_file "l" { path = "/a" line = "" }`,
	}

	for name, document := range cases {
		if _, err := Parse([]byte(document), FormatHCL, nil); err == nil {
			t.Errorf("%s: Parse succeeded, want validation error", name)
		}
	}
}

func TestParseRequisites(t *testing.T) {

	document := []byte(`
package "nginx" {
  ensure = "present"
}

file "nginx-conf" {
  path    = "/etc/nginx/nginx.conf"
  content = "worker_processes auto;"
  require = ["package.nginx"]
}

service "nginx" {
  ensure = "running"
  watch  = ["file.nginx-conf"]
}
`)

	state, err := Parse(document, FormatHCL, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Files[0].Require) != 1 || state.Files[0].Require[0] != "package.nginx" {
		t.Errorf("file require = %v, want [package.nginx]", state.Files[0].Require)
	}
	if len(state.Services[0].Watch) != 1 || state.Services[0].Watch[0] != "file.nginx-conf" {
		t.Errorf("service watch = %v, want [file.nginx-conf]", state.Services[0].Watch)
	}
}

func TestParseRequisitesYAML(t *testing.T) {

	document := []byte("services:\n  nginx:\n    ensure: running\n    watch: [file.nginx-conf]\n")

	state, err := Parse(document, FormatYAML, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Services[0].Watch) != 1 || state.Services[0].Watch[0] != "file.nginx-conf" {
		t.Errorf("service watch = %v, want [file.nginx-conf]", state.Services[0].Watch)
	}
}

func TestParseHCLPackageEnsureDefaults(t *testing.T) {

	document := []byte("package \"curl\" {}\nservice \"cron\" {}\n")

	state, err := Parse(document, FormatHCL, nil)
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

func TestParseYAMLWithJinja(t *testing.T) {

	document := []byte(`
{% set base = "/etc" %}
files:
  motd:
    path: {{ base }}/motd
    content: welcome
  hosts:
    path: {{ base }}/hosts
    content: |
      {% for host in ["alpha", "beta"] %}10.0.0.1 {{ host }}
      {% endfor %}
packages:
  nginx:
    ensure: present
services:
  nginx:
    ensure: running
`)

	state, err := Parse(document, FormatYAML, nil)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(state.Files) != 2 {
		t.Fatalf("got %d files, want 2", len(state.Files))
	}

	// Sorted by name: hosts before motd.
	if state.Files[0].Name != "hosts" || state.Files[0].Path != "/etc/hosts" {
		t.Errorf("unexpected file: %+v", state.Files[0])
	}
	if state.Files[1].Name != "motd" || state.Files[1].Path != "/etc/motd" {
		t.Errorf("unexpected file: %+v", state.Files[1])
	}

	if len(state.Packages) != 1 || state.Packages[0].Name != "nginx" {
		t.Errorf("unexpected packages: %+v", state.Packages)
	}
	if len(state.Services) != 1 || state.Services[0].Name != "nginx" {
		t.Errorf("unexpected services: %+v", state.Services)
	}
}

func TestParseYAMLWithVars(t *testing.T) {

	document := []byte("files:\n  motd:\n    path: /etc/motd\n    content: welcome to {{ hostname }}\n")
	vars := map[string]any{"hostname": "node-1"}

	state, err := Parse(document, FormatYAML, vars)
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if state.Files[0].Content != "welcome to node-1" {
		t.Errorf("content = %q, want %q", state.Files[0].Content, "welcome to node-1")
	}
}

func TestParseInvalidEnsure(t *testing.T) {

	document := []byte("packages:\n  nginx:\n    ensure: maybe\n")

	_, err := Parse(document, FormatYAML, nil)
	if err == nil {
		t.Fatal("expected an error for an invalid package ensure")
	}
}

func TestParseUnknownFormat(t *testing.T) {

	_, err := Parse([]byte("files: {}"), "toml", nil)
	if err == nil {
		t.Fatal("expected an error for unknown format")
	}
}

func TestParseMissingPath(t *testing.T) {

	document := []byte("files:\n  motd:\n    content: welcome\n")

	_, err := Parse(document, FormatYAML, nil)
	if err == nil {
		t.Fatal("expected an error for a file resource without a path")
	}
}
