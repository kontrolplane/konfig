package agent

import (
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func boolPtr(v bool) *bool { return &v }

// The three renderings are what the resource is: one declaration that a Debian
// host, a Fedora host and an Alpine host each read as their own. Rendering is
// pure, so it is tested directly rather than through a package manager.

// TestDebianSourcesRendersADeb822Stanza checks the rendered stanza. Trusted is
// the opt-out, so it must not appear on a verified repository.
func TestDebianSourcesRendersADeb822Stanza(t *testing.T) {

	repo := types.PkgRepo{
		Name:       "docker",
		URI:        "https://download.docker.com/linux/debian",
		Suites:     []string{"bookworm"},
		Components: []string{"stable"},
		Key:        "-----BEGIN PGP PUBLIC KEY BLOCK-----",
	}

	got := debianSources(repo, "/etc/apt/keyrings/docker.asc")

	for _, want := range []string{
		"Types: deb",
		"URIs: https://download.docker.com/linux/debian",
		"Suites: bookworm",
		"Components: stable",
		"Signed-By: /etc/apt/keyrings/docker.asc",
		"Enabled: yes",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("rendered stanza is missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "Trusted:") {
		t.Errorf("a verified repository declared Trusted:\n%s", got)
	}
}

// apt rejects a stanza with no Suites rather than defaulting it, so a flat
// repository - the shape a small vendor publishes - would have failed
// `apt-get update` on every host that took it. "/" is how apt spells the whole
// tree sitting at the url.
//
// No key, so nothing to sign against: Signed-By must be omitted rather than
// pointing at a path that was never written.
func TestAFlatRepositoryStillDeclaresASuite(t *testing.T) {

	got := debianSources(types.PkgRepo{Name: "vendor", URI: "https://example.test/repo"}, "")

	if !strings.Contains(got, "Suites: /") {
		t.Errorf("a repository with no suites rendered without one:\n%s", got)
	}
	if strings.Contains(got, "Signed-By:") {
		t.Errorf("a keyless repository rendered Signed-By:\n%s", got)
	}
}

func TestDisablingVerificationIsExplicitOnApt(t *testing.T) {

	got := debianSources(types.PkgRepo{
		Name: "internal", URI: "https://example.test/repo", GPGCheck: boolPtr(false),
	}, "")

	if !strings.Contains(got, "Trusted: yes") {
		t.Errorf("gpg_check = false did not render apt's opt-out:\n%s", got)
	}
}

func TestRpmRepoRendersAnIniSection(t *testing.T) {

	repo := types.PkgRepo{
		Name:        "docker",
		Description: "Docker CE Stable",
		URI:         "https://download.docker.com/linux/fedora/$releasever/$basearch/stable",
		Key:         "-----BEGIN PGP PUBLIC KEY BLOCK-----",
	}

	got := rpmRepo(repo, "/etc/pki/rpm-gpg/RPM-GPG-KEY-docker")

	for _, want := range []string{
		"[docker]",
		"name=Docker CE Stable",
		"baseurl=https://download.docker.com/linux/fedora/$releasever/$basearch/stable",
		"enabled=1",
		"gpgcheck=1",
		"gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-docker",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("rendered repo is missing %q:\n%s", want, got)
		}
	}
}

// The label falls back to the name, because an rpm repo with an empty `name=`
// renders as a blank line in `dnf repolist` rather than failing.
func TestAnRpmRepoWithoutADescriptionIsLabelledByItsName(t *testing.T) {

	got := rpmRepo(types.PkgRepo{Name: "vendor", URI: "https://example.test/repo"}, "")

	if !strings.Contains(got, "name=vendor") {
		t.Errorf("a repository with no description rendered without a label:\n%s", got)
	}
}

// The three policy fields default to on when the document omits them, which the
// renderers read through the accessors rather than by testing the pointer.
func TestPolicyDefaultsAreOn(t *testing.T) {

	repo := types.PkgRepo{Name: "vendor", URI: "https://example.test/repo"}

	if !repo.Checked() || !repo.Active() || !repo.Refreshes() {
		t.Errorf("an undeclared policy did not default to on: checked=%v active=%v refreshes=%v",
			repo.Checked(), repo.Active(), repo.Refreshes())
	}

	off := types.PkgRepo{GPGCheck: boolPtr(false), Enabled: boolPtr(false), Refresh: boolPtr(false)}
	if off.Checked() || off.Active() || off.Refreshes() {
		t.Error("an explicitly disabled policy read as on")
	}
}

// Every supported manager has a layout, and an unsupported one fails naming
// itself rather than writing a file nothing reads.
//
// One of the two must be set: a manager either owns a file per repository
// or a line in a shared one.
func TestEveryPackageManagerHasARepositoryLayout(t *testing.T) {

	repo := types.PkgRepo{Name: "vendor"}

	for _, manager := range packageManagers {
		layout, err := repoLayout(manager, repo)
		if err != nil {
			t.Errorf("%s has no pkgrepo layout: %v", manager.binary, err)
			continue
		}
		if layout.definitionPath == "" {
			t.Errorf("%s has a layout with no definition path", manager.binary)
		}
		if (layout.content == nil) == (layout.line == nil) {
			t.Errorf("%s must render either a file or a line, not both or neither", manager.binary)
		}
	}

	if _, err := repoLayout(packageManager{binary: "pkg"}, repo); err == nil {
		t.Error("an unsupported package manager produced a layout instead of an error")
	}
}

// apk keeps every repository in one file, so this resource owns a *line* in it.
// Writing the file would delete the host's own mirrors, which is the mistake this
// layout exists to avoid.
func TestApkOwnsALineRatherThanTheRepositoriesFile(t *testing.T) {

	layout, err := repoLayout(packageManager{binary: "apk"}, types.PkgRepo{Name: "vendor"})
	if err != nil {
		t.Fatal(err)
	}
	if layout.line == nil {
		t.Fatal("the apk layout writes a whole file, which would delete the host's own mirrors")
	}
	if layout.definitionPath != "/etc/apk/repositories" {
		t.Errorf("apk repositories path is %q", layout.definitionPath)
	}
}
