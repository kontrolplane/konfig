package saltimport

import (
	"strings"
	"testing"
)

// The mapping that carries the overwhelming majority of a real state tree, and
// the two details that decide whether the output is usable at all: requisites
// have to resolve, and a name has to be a name.
func TestTranslatesTheCommonStates(t *testing.T) {

	hcl := translate(t, `
nginx:
  pkg.installed:
    - name: nginx
    - version: 1.24.0
  service.running:
    - enable: True
    - require:
      - pkg: nginx
    - watch:
      - file: /etc/nginx/nginx.conf

/etc/nginx/nginx.conf:
  file.managed:
    - source: salt://nginx/nginx.conf
    - mode: 644
    - user: root
`)

	for _, want := range []string{
		`package "nginx" {`,
		`version = "1.24.0"`,
		`service "nginx" {`,
		`enabled = true`,
		// salt:// is the same idea as konfig://, under another scheme.
		`source = "konfig://nginx/nginx.conf"`,
		`mode   = "644"`,
		`owner  = "root"`,
	} {
		if !strings.Contains(hcl, want) {
			t.Errorf("missing %q in:\n%s", want, hcl)
		}
	}

	// salt names a file state by its path, which is not an identifier and whose
	// requisite reference would not parse as HCL at all. The name is made; the
	// path is kept.
	if !strings.Contains(hcl, `file "etc_nginx_nginx_conf" {`) {
		t.Errorf("a path-named state did not become an identifier:\n%s", hcl)
	}
	if !strings.Contains(hcl, `path   = "/etc/nginx/nginx.conf"`) {
		t.Errorf("the path was lost when the name was made:\n%s", hcl)
	}
	// And the requisite points at the name that exists.
	if !strings.Contains(hcl, `watch   = [file.etc_nginx_nginx_conf]`) {
		t.Errorf("a requisite does not resolve to the renamed resource:\n%s", hcl)
	}
	if !strings.Contains(hcl, `require = [package.nginx]`) {
		t.Errorf("pkg: nginx did not become package.nginx:\n%s", hcl)
	}
}

// Jinja interpolation translates; jinja control flow does not, and the
// difference is the whole boundary.
func TestJinjaBoundary(t *testing.T) {

	interpolated := TranslateFile("motd.sls", `
/etc/motd:
  file.managed:
    - contents: "on {{ grains['host'] }} in {{ pillar['env'] }}"
`)
	if interpolated.Class != Translated {
		t.Errorf("interpolation should translate, got %s: %v", interpolated.Class, interpolated.Notes)
	}
	// A grain is a fact (a bare variable); pillar is a value.
	if !strings.Contains(interpolated.HCL, "${host}") || !strings.Contains(interpolated.HCL, "${value.env}") {
		t.Errorf("jinja was not translated:\n%s", interpolated.HCL)
	}

	looped := TranslateFile("loop.sls", `
{% for site in pillar['sites'] %}
{{ site }}:
  file.managed:
    - name: /etc/{{ site }}.conf
{% endfor %}
`)
	if looped.Class != NeedsRewrite {
		t.Errorf("a loop should need a rewrite, got %s", looped.Class)
	}
	// Nothing is lost: the original is emitted as a comment, so the file is a
	// starting point rather than a deletion.
	if !strings.Contains(looped.HCL, "# {% for site") {
		t.Errorf("the original was not preserved:\n%s", looped.HCL)
	}
	if len(looped.Notes) == 0 || !strings.Contains(looped.Notes[0], "module included several times") {
		t.Errorf("the note should say what to do instead: %v", looped.Notes)
	}
}

// An expression konfig cannot express is reported and left visible, so it fails
// `konfig validate` loudly rather than converging as an empty string.
func TestUnreadableJinjaIsLeftVisible(t *testing.T) {

	file := TranslateFile("x.sls", `
/etc/thing:
  file.managed:
    - contents: "{{ salt['mine.get']('*', 'network.ip_addrs') }}"
`)

	if !strings.Contains(file.HCL, "{{") {
		t.Errorf("an untranslatable expression was silently removed:\n%s", file.HCL)
	}
	if len(file.Notes) == 0 {
		t.Error("an untranslatable expression produced no note")
	}
}

// A state with no konfig equivalent becomes a named stub rather than vanishing,
// which is the difference between a partial translation and a trap.
func TestUnmappedStatesBecomeStubs(t *testing.T) {

	file := TranslateFile("selinux.sls", `
mypolicy:
  selinux.module:
    - name: mypolicy
`)

	if file.Class != TranslatedWithStubs {
		t.Errorf("class = %s, want translated-with-stubs", file.Class)
	}
	if !strings.Contains(file.HCL, "TODO: mypolicy (selinux.module)") {
		t.Errorf("the unmapped state was not named:\n%s", file.HCL)
	}
	if !strings.Contains(file.HCL, "command") {
		t.Errorf("the stub should name konfig's escape hatch:\n%s", file.HCL)
	}
}

// salt's five cron fields become konfig's one expression, defaulting the way
// crontab does rather than leaving gaps.
func TestCronScheduleIsAssembled(t *testing.T) {

	hcl := translate(t, `
backup:
  cron.present:
    - name: /usr/local/bin/backup.sh
    - user: root
    - hour: 3
    - minute: 0
`)

	if !strings.Contains(hcl, `schedule = "0 3 * * *"`) {
		t.Errorf("cron fields were not assembled:\n%s", hcl)
	}
	if !strings.Contains(hcl, `command  = "/usr/local/bin/backup.sh"`) {
		t.Errorf("the cron command is missing:\n%s", hcl)
	}
}

// salt spells them onchanges/onfail; konfig spells them with underscores.
func TestRequisiteNamesAreTranslated(t *testing.T) {

	hcl := translate(t, `
restart:
  cmd.run:
    - name: /opt/restart.sh
    - onchanges:
      - file: /etc/app.conf
    - onfail:
      - service: app
`)

	if !strings.Contains(hcl, "on_changes = [file.etc_app_conf]") {
		t.Errorf("onchanges was not translated:\n%s", hcl)
	}
	if !strings.Contains(hcl, "on_fail    = [service.app]") {
		t.Errorf("onfail was not translated:\n%s", hcl)
	}
}

func TestSaltName(t *testing.T) {

	cases := map[string]string{
		"/etc/nginx/nginx.conf": "etc_nginx_nginx_conf",
		"nginx":                 "nginx",
		"my-service":            "my_service",
		"/var/www/":             "var_www",
		// An identifier cannot begin with a digit.
		"7zip": "n7zip",
		// Something with nothing usable in it still gets a name rather than an
		// empty label that would not parse.
		"///": "unnamed",
	}

	for input, want := range cases {
		if got := saltName(input); got != want {
			t.Errorf("saltName(%q) = %q, want %q", input, got, want)
		}
	}
}

// translate is the happy path helper: it fails the test if the file did not
// translate cleanly, since these cases are about the mapping rather than the
// classification.
func translate(t *testing.T, sls string) string {
	t.Helper()

	file := TranslateFile("test.sls", sls)
	if file.Class == NeedsRewrite {
		t.Fatalf("expected a translation, got %s: %v", file.Class, file.Notes)
	}
	return file.HCL
}
