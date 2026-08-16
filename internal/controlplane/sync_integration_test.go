package controlplane

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

// syncGitSource is the write path that rewrites an organisation's entire
// configuration and prunes what a repo no longer declares, and it had no test of
// its own: the clone, the sha, the files/ gather and - most of all - the
// invariant it promises, that a manifest which fails to parse writes **nothing**.
// That last one is the difference between a bad commit being a failed sync and a
// bad commit deleting a fleet's configuration.
//
// A local repo is a real clone as far as git is concerned, so this exercises the
// actual command rather than a stand-in. Needs git and a database, and skips
// without either.

// gitRepo lays out a git repository in a temp dir and commits everything.
func gitRepo(t *testing.T, files map[string]string) string {
	t.Helper()

	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not available")
	}

	dir := t.TempDir()
	writeRepoFiles(t, dir, files)

	run := func(args ...string) {
		t.Helper()
		command := exec.Command("git", args...)
		command.Dir = dir
		command.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=konfig", "GIT_AUTHOR_EMAIL=konfig@example.com",
			"GIT_COMMITTER_NAME=konfig", "GIT_COMMITTER_EMAIL=konfig@example.com",
		)
		if output, err := command.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, output)
		}
	}

	run("init", "--initial-branch=main")
	run("add", ".")
	run("commit", "-m", "initial")
	return dir
}

func writeRepoFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		path := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func commitAll(t *testing.T, dir, message string) {
	t.Helper()
	for _, args := range [][]string{{"add", "-A"}, {"commit", "-m", message}} {
		command := exec.Command("git", args...)
		command.Dir = dir
		command.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=konfig", "GIT_AUTHOR_EMAIL=konfig@example.com",
			"GIT_COMMITTER_NAME=konfig", "GIT_COMMITTER_EMAIL=konfig@example.com",
		)
		if output, err := command.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, output)
		}
	}
}

const syncManifest = `
profile "web" {
  document = "profiles/web.hcl"
  priority = 10
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }
}

value "fleet" {
  data = { environment = "production" }
}
`

const syncDocument = `
file "banner" {
  path   = "/etc/banner"
  source = "konfig://banner.txt"
}
`

func TestSyncGitSourceClonesAndReconciles(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewMemory(), nil)
	cp.authDB = db

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('sync-test') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"profiles", "values", "files", "audit_log"} {
			db.Exec(`DELETE FROM `+table+` WHERE organisation_id = $1`, org)
		}
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	repo := gitRepo(t, map[string]string{
		"konfig.hcl":       syncManifest,
		"profiles/web.hcl": syncDocument,
		"files/banner.txt": "hello\n",
		"files/motd.tmpl":  "welcome\n",
		"README.md":        "not config\n",
	})

	source := types.GitSource{OrganisationId: org, Repo: repo, Branch: "main"}

	sha, counts, err := cp.syncGitSource(source)
	if err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	if sha == "" {
		t.Error("sync recorded no sha")
	}
	if !counts.changed() {
		t.Error("the first sync of a repo reported no changes")
	}

	profiles, err := queries.ListProfiles(db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(profiles) != 1 || profiles[0].Name != "web" {
		t.Fatalf("profiles = %+v, want the repo's one profile", profiles)
	}

	artifacts, err := queries.ListFiles(db, org)
	if err != nil {
		t.Fatal(err)
	}
	// files/ only: README.md at the root is not an artifact.
	if len(artifacts) != 2 {
		t.Errorf("artifacts = %d, want the two under files/", len(artifacts))
	}

	// A second sync of the same commit changes nothing: that is what makes the
	// two-minute poll cheap and what stops it publishing an event every tick.
	if _, again, err := cp.syncGitSource(source); err != nil {
		t.Fatalf("re-sync failed: %v", err)
	} else if again.changed() {
		t.Errorf("an unchanged re-sync reported changes: %+v", again)
	}
}

// The invariant worth the most: a manifest that does not parse must leave the
// organisation's configuration exactly as it was. Parse-before-delete is what
// stops one bad commit from pruning every profile a fleet depends on.
func TestSyncGitSourceWritesNothingWhenTheManifestFails(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewMemory(), nil)
	cp.authDB = db

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('sync-broken') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"profiles", "values", "files", "audit_log"} {
			db.Exec(`DELETE FROM `+table+` WHERE organisation_id = $1`, org)
		}
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	repo := gitRepo(t, map[string]string{
		"konfig.hcl":       syncManifest,
		"profiles/web.hcl": syncDocument,
		"files/banner.txt": "hello\n",
	})
	source := types.GitSource{OrganisationId: org, Repo: repo, Branch: "main"}

	if _, _, err := cp.syncGitSource(source); err != nil {
		t.Fatalf("the good sync failed: %v", err)
	}

	before, err := queries.ListProfiles(db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(before) != 1 {
		t.Fatalf("expected the profile to be synced first, got %+v", before)
	}

	// Now break the manifest and commit it, the way a bad pull request would.
	writeRepoFiles(t, repo, map[string]string{
		"konfig.hcl": "profile \"web\" { document = \n",
	})
	commitAll(t, repo, "break the manifest")

	if _, _, err := cp.syncGitSource(source); err == nil {
		t.Fatal("a manifest that does not parse synced successfully")
	}

	after, err := queries.ListProfiles(db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != len(before) || after[0].Name != before[0].Name {
		t.Errorf("a failed sync changed the configuration:\n before %+v\n after  %+v", before, after)
	}
}

// A repo with no manifest is files-only and backward compatible: it must sync
// its artifacts without pruning config it never declared.
func TestSyncGitSourceWithoutAManifestIsFilesOnly(t *testing.T) {

	db := openTestDB(t)
	cp := NewControlplane(storage.NewMemory(), nil)
	cp.authDB = db

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('sync-files-only') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"profiles", "files", "audit_log"} {
			db.Exec(`DELETE FROM `+table+` WHERE organisation_id = $1`, org)
		}
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	repo := gitRepo(t, map[string]string{"files/banner.txt": "hello\n"})

	if _, _, err := cp.syncGitSource(types.GitSource{OrganisationId: org, Repo: repo, Branch: "main"}); err != nil {
		t.Fatalf("a files-only repo failed to sync: %v", err)
	}

	artifacts, err := queries.ListFiles(db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(artifacts) != 1 {
		t.Errorf("artifacts = %d, want the one under files/", len(artifacts))
	}
}
