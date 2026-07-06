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
