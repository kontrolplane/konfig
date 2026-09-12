package gitsync

import (
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/kontrolplane/konfig/internal/testdb"

	"github.com/kontrolplane/konfig/internal/testrepo"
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

// TestSyncGitSourceClonesAndReconciles drives a real clone and reconcile. Only
// files/ becomes artifacts, so a README.md at the root is not one, and a second
// sync of the same commit changes nothing: that is what makes the two-minute
// poll cheap and what stops it publishing an event every tick.
func TestSyncGitSourceClonesAndReconciles(t *testing.T) {

	db := testdb.Open(t)
	sy, _ := testSyncer(db)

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

	repo := testrepo.Build(t, map[string]string{
		"konfig.hcl":       syncManifest,
		"profiles/web.hcl": syncDocument,
		"files/banner.txt": "hello\n",
		"files/motd.tmpl":  "welcome\n",
		"README.md":        "not config\n",
	})

	source := types.GitSource{OrganisationId: org, Repo: repo, Branch: "main"}

	sha, counts, err := sy.Sync(t.Context(), source)
	if err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	if sha == "" {
		t.Error("sync recorded no sha")
	}
	if !counts.changed() {
		t.Error("the first sync of a repo reported no changes")
	}

	profiles, err := queries.ListProfiles(t.Context(), db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(profiles) != 1 || profiles[0].Name != "web" {
		t.Fatalf("profiles = %+v, want the repo's one profile", profiles)
	}

	artifacts, err := queries.ListFiles(t.Context(), db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(artifacts) != 2 {
		t.Errorf("artifacts = %d, want the two under files/", len(artifacts))
	}

	if _, again, err := sy.Sync(t.Context(), source); err != nil {
		t.Fatalf("re-sync failed: %v", err)
	} else if again.changed() {
		t.Errorf("an unchanged re-sync reported changes: %+v", again)
	}
}

// The invariant worth the most: a manifest that does not parse must leave the
// organisation's configuration exactly as it was. Parse-before-delete is what
// stops one bad commit from pruning every profile a fleet depends on.
//
// Now break the manifest and commit it, the way a bad pull request would.
func TestSyncGitSourceWritesNothingWhenTheManifestFails(t *testing.T) {

	db := testdb.Open(t)
	sy, _ := testSyncer(db)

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

	repo := testrepo.Build(t, map[string]string{
		"konfig.hcl":       syncManifest,
		"profiles/web.hcl": syncDocument,
		"files/banner.txt": "hello\n",
	})
	source := types.GitSource{OrganisationId: org, Repo: repo, Branch: "main"}

	if _, _, err := sy.Sync(t.Context(), source); err != nil {
		t.Fatalf("the good sync failed: %v", err)
	}

	before, err := queries.ListProfiles(t.Context(), db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(before) != 1 {
		t.Fatalf("expected the profile to be synced first, got %+v", before)
	}

	testrepo.Write(t, repo, map[string]string{
		"konfig.hcl": "profile \"web\" { document = \n",
	})
	testrepo.Commit(t, repo, "break the manifest")

	if _, _, err := sy.Sync(t.Context(), source); err == nil {
		t.Fatal("a manifest that does not parse synced successfully")
	}

	after, err := queries.ListProfiles(t.Context(), db, org)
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

	db := testdb.Open(t)
	sy, _ := testSyncer(db)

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

	repo := testrepo.Build(t, map[string]string{"files/banner.txt": "hello\n"})

	if _, _, err := sy.Sync(t.Context(), types.GitSource{OrganisationId: org, Repo: repo, Branch: "main"}); err != nil {
		t.Fatalf("a files-only repo failed to sync: %v", err)
	}

	artifacts, err := queries.ListFiles(t.Context(), db, org)
	if err != nil {
		t.Fatal(err)
	}
	if len(artifacts) != 1 {
		t.Errorf("artifacts = %d, want the one under files/", len(artifacts))
	}
}
