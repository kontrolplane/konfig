package agent

import (
	"fmt"
	"os"
	"regexp"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// managedByKonfig heads every file this resource writes, so an operator who
// finds one by hand knows it is converged and that editing it will be undone.
const managedByKonfig = "# managed by konfig - edit the config repository, not this file"

// applyPkgRepoResource converges a third-party package repository: its
// definition file, its signing key, and the index refresh that makes a package
// from it installable in the same converge.
//
// One declaration, three shapes. apt reads a deb822 stanza under
// sources.list.d, rpm hosts an ini section under yum.repos.d, and apk a bare url
// line in a shared file - so the resource renders whichever its host understands
// rather than the document naming a distribution. That divergence is the whole
// reason the kind exists: expressing it with `file` resources meant a document
// per distro, or a `command` and no idempotency at all.
//
// It composes the file resource rather than writing bytes itself, which is not
// only less code: it inherits the atomic write, so a half-written sources file
// can never be read by an `apt-get update` running beside the converge.
//
// The key is written before the definition that references it, so a refresh
// triggered by the definition never runs against a Signed-By path that does
// not exist yet. Only after a real change, and only when asked: the refresh
// is the expensive part of this resource, and running it on an unchanged
// converge would put an `apt-get update` on every host on every drift
// check.
func applyPkgRepoResource(repo types.PkgRepo, test bool) (bool, string, error) {

	if repo.Name == "" {
		return false, "", fmt.Errorf("pkgrepo resource is missing a name")
	}

	ensure := repo.Ensure
	if ensure == "" {
		ensure = "present"
	}
	if ensure != "present" && ensure != "absent" {
		return false, "", fmt.Errorf("pkgrepo resource %q has invalid ensure %q", repo.Name, ensure)
	}

	manager, err := detectPackageManager()
	if err != nil {
		return false, "", err
	}

	layout, err := repoLayout(manager, repo)
	if err != nil {
		return false, "", err
	}

	keyChanged, err := layout.convergeKey(repo, ensure, test)
	if err != nil {
		return false, "", err
	}

	definitionChanged, err := layout.convergeDefinition(repo, ensure, test)
	if err != nil {
		return false, "", err
	}

	changed := keyChanged || definitionChanged
	if !changed {
		return false, "", nil
	}

	if test {
		if ensure == "absent" {
			return true, "would remove repository", nil
		}
		return true, "would configure repository", nil
	}

	if repo.Refreshes() {
		if err := manager.refreshIndex(); err != nil {
			return true, "", fmt.Errorf("repository written but the index refresh failed: %w", err)
		}
		return true, "repository " + pastTenseRepo(ensure) + ", index refreshed", nil
	}

	return true, "repository " + pastTenseRepo(ensure), nil
}

func pastTenseRepo(ensure string) string {
	if ensure == "absent" {
		return "removed"
	}
	return "configured"
}

// repoFiles is where one repository lives on a host, and how its definition is
// spelled there.
type repoFiles struct {
	// keyPath is where the signing key is written, empty on a host whose manager
	// takes no key file.
	keyPath string
	// definitionPath is the file holding the repository definition.
	definitionPath string
	// content renders the definition, given the resolved key path.
	content func(repo types.PkgRepo, keyPath string) string
	// line is set instead of content on a manager whose repositories share one
	// file (apk), where the resource owns a line rather than the file.
	line func(repo types.PkgRepo) string
}

// repoLayout picks the layout for the host's package manager.
//
// .asc rather than the dearmoured .gpg: an armoured key is what a
// repository publishes and what a document can hold as text, and apt has
// read armoured keyrings from Signed-By since Debian 11. Dearmouring would
// mean shelling out to gpg on every host to produce a file konfig could not
// then compare without repeating the work. apk verifies against every key
// in the directory and identifies them by filename, so the name is the
// whole convention.
func repoLayout(manager packageManager, repo types.PkgRepo) (repoFiles, error) {

	switch manager.binary {
	case "apt-get":
		return repoFiles{
			keyPath:        "/etc/apt/keyrings/" + repo.Name + ".asc",
			definitionPath: "/etc/apt/sources.list.d/" + repo.Name + ".sources",
			content:        debianSources,
		}, nil

	case "dnf", "yum":
		return repoFiles{
			keyPath:        "/etc/pki/rpm-gpg/RPM-GPG-KEY-" + repo.Name,
			definitionPath: "/etc/yum.repos.d/" + repo.Name + ".repo",
			content:        rpmRepo,
		}, nil

	case "apk":
		return repoFiles{
			keyPath:        "/etc/apk/keys/" + repo.Name + ".rsa.pub",
			definitionPath: "/etc/apk/repositories",
			line:           func(r types.PkgRepo) string { return r.URI },
		}, nil

	default:
		return repoFiles{}, fmt.Errorf("pkgrepo is not supported on a host managed by %s", manager.binary)
	}
}

// convergeKey writes (or removes) the repository's signing key.
//
// A key already on disk is neither re-fetched nor previewed as a change: the
// fetch is a request to somebody else's server, and doing it on every converge
// of every host was both a standing load on them and a way for their outage to
// fail a resource that was already correct. A dry run still never reaches out -
// it reports what it can see locally, which now means an already-keyed host
// previews clean instead of always saying "would configure". The cost is that
// neither a real converge nor a dry run notices a key that changed upstream
// under an unchanged URL, which is the argument for inlining it with `key`.
// 0644, because apt and dnf both read the keyring as the
// unprivileged user their update runs as; a key is public by definition, so
// there is nothing here to protect.
func (f repoFiles) convergeKey(repo types.PkgRepo, ensure string, test bool) (bool, error) {

	if f.keyPath == "" {
		return false, nil
	}

	if ensure == "absent" {
		changed, _, err := applyFileResource(
			types.File{Name: repo.Name + "_key", Path: f.keyPath, Ensure: "absent"}, test, noChange)
		return changed, err
	}

	key := repo.Key
	if key == "" && repo.KeyURL != "" {
		// A key already on disk is not re-fetched.
		//
		// The fetch used to be unconditional on every non-test converge, before
		// anything was compared - so each keyed repository cost one outbound
		// request to somebody else's server per host per drift interval, and a
		// key host that was down or rate-limiting failed the resource rather than
		// leaving an already-correct key alone. The Refreshes() gate next door is
		// the pattern this should have followed from the start.
		//
		// A key is a long-lived credential and a rotation is a `key` or a new
		// `key_url`, both of which change the declaration - so "the file is
		// already there" is the right condition. There is no digest to compare
		// against: the URL is the only identity the document gives it.
		existing, readErr := os.ReadFile(f.keyPath)
		if readErr == nil && len(existing) > 0 {
			return false, nil
		}

		// And a dry run says "would configure" only when there is genuinely
		// nothing on disk. Hard-coding changed=true meant `--test` and `konfig
		// plan` never previewed clean for any host with a keyed repository - the
		// report-crying-wolf failure applyDirectory was rewritten to end.
		if test {
			return true, nil
		}
		fetched, err := download(repo.KeyURL)
		if err != nil {
			return false, fmt.Errorf("fetching the signing key for %q: %w", repo.Name, err)
		}
		key = string(fetched)
	}
	if key == "" {
		return false, nil
	}
	if !strings.HasSuffix(key, "\n") {
		key += "\n"
	}

	changed, _, err := applyFileResource(
		types.File{Name: repo.Name + "_key", Path: f.keyPath, Content: key, Mode: "0644"}, test, noChange)
	return changed, err
}

// convergeDefinition writes (or removes) the repository definition itself.
//
// apk keeps every repository in one file, so this resource owns a line in
// it rather than the file: writing the file would delete the host's own
// mirrors.
func (f repoFiles) convergeDefinition(repo types.PkgRepo, ensure string, test bool) (bool, error) {

	if f.line != nil {
		return applyRepoLine(f, repo, ensure, test)
	}

	if ensure == "absent" {
		changed, _, err := applyFileResource(
			types.File{Name: repo.Name + "_repo", Path: f.definitionPath, Ensure: "absent"}, test, noChange)
		return changed, err
	}

	keyPath := ""
	if repo.Key != "" || repo.KeyURL != "" {
		keyPath = f.keyPath
	}

	changed, _, err := applyFileResource(types.File{
		Name:    repo.Name + "_repo",
		Path:    f.definitionPath,
		Content: f.content(repo, keyPath),
		Mode:    "0644",
	}, test, noChange)
	return changed, err
}

// applyRepoLine converges the repository's line in a shared repositories file.
//
// A repository that is configured but disabled is a comment on apk, which
// has no enabled flag of its own: the url stays in the file so the intent
// survives review, and apk does not fetch from it. Anchored on the url so
// enabling a repository rewrites its commented line rather than appending a
// second copy of it.
func applyRepoLine(f repoFiles, repo types.PkgRepo, ensure string, test bool) (bool, error) {

	line := f.line(repo)
	if ensure == "present" && !repo.Active() {
		line = "#" + line
	}

	changed, _, err := applyLineInFileResource(types.LineInFile{
		Name:   repo.Name,
		Path:   f.definitionPath,
		Line:   line,
		Ensure: ensure,
		Regexp: "^#?" + regexp.QuoteMeta(f.line(repo)) + "$",
	}, test)
	return changed, err
}

// debianSources renders an apt deb822 stanza.
//
// A repository with no suite is a flat one, whose whole tree sits at the
// url. apt spells that "/", and omitting Suites entirely is a parse error
// rather than a default, so it is filled in here instead of failing on the
// host. apt has no per-repository gpgcheck; trusted=yes is how it spells
// "install from here without verifying", and it prints a warning on every
// update, which is the right amount of noise for what it means.
func debianSources(repo types.PkgRepo, keyPath string) string {

	suites := repo.Suites
	if len(suites) == 0 {
		suites = []string{"/"}
	}

	lines := []string{
		managedByKonfig,
		"Types: deb",
		"URIs: " + repo.URI,
		"Suites: " + strings.Join(suites, " "),
	}
	if len(repo.Components) > 0 {
		lines = append(lines, "Components: "+strings.Join(repo.Components, " "))
	}
	if len(repo.Architectures) > 0 {
		lines = append(lines, "Architectures: "+strings.Join(repo.Architectures, " "))
	}
	if keyPath != "" {
		lines = append(lines, "Signed-By: "+keyPath)
	}
	lines = append(lines, "Enabled: "+yesNo(repo.Active()))
	if !repo.Checked() {
		lines = append(lines, "Trusted: yes")
	}

	return strings.Join(lines, "\n") + "\n"
}

// rpmRepo renders a yum/dnf .repo section.
func rpmRepo(repo types.PkgRepo, keyPath string) string {

	lines := []string{
		managedByKonfig,
		"[" + repo.Name + "]",
		"name=" + repo.Label(),
		"baseurl=" + repo.URI,
		"enabled=" + oneZero(repo.Active()),
		"gpgcheck=" + oneZero(repo.Checked()),
	}
	if keyPath != "" {
		lines = append(lines, "gpgkey=file://"+keyPath)
	}

	return strings.Join(lines, "\n") + "\n"
}

func yesNo(on bool) string {
	if on {
		return "yes"
	}
	return "no"
}

func oneZero(on bool) string {
	if on {
		return "1"
	}
	return "0"
}

// noChange is the change recorder for an applier composed inside another
// resource: the inner file's fields are an implementation detail of the
// repository, and reporting "content" against a sources.list.d path would
// describe the mechanism rather than what the operator declared.
func noChange(field, from, to string) {}
