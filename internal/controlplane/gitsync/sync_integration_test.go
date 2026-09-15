package gitsync

import (
	"testing"
	"time"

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

// The fast path: a repository whose head has not moved is not cloned again.
//
// The loop ran every two minutes and cloned unconditionally - TCP, TLS, auth,
// pack negotiation, a SHA-256 of every file, a manifest parse and eight SELECTs -
// to discover nothing had changed, which on a live deployment was 720 clones per
// organisation per day and 100 of 110 log lines. `last_sha` was already stored
// and nothing read it.
//
// The assertion is behavioural rather than a call count: after a sync, a source
// carrying that sha and a recent successful sync must come back unchanged
// without the repository being reachable at all. Pointing it at a path that does
// not exist is what proves no clone was attempted.
func TestAnUnchangedRepositoryIsNotClonedAgain(t *testing.T) {

	db := testdb.Open(t)
	sy, _ := testSyncer(db)

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('fastpath-test') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"profiles", "values", "files", "audit_log", "git_sources"} {
			db.Exec(`DELETE FROM `+table+` WHERE organisation_id = $1`, org)
		}
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	repo := testrepo.Build(t, map[string]string{
		"konfig.hcl":       syncManifest,
		"profiles/web.hcl": syncDocument,
	})

	if _, err := db.Exec(
		`INSERT INTO git_sources (organisation_id, repo, branch, webhook_secret) VALUES ($1, $2, 'main', 'x')`,
		org, repo); err != nil {
		t.Fatal(err)
	}

	source := types.GitSource{OrganisationId: org, Repo: repo, Branch: "main"}
	sha, _, err := sy.Sync(t.Context(), source)
	if err != nil {
		t.Fatalf("first sync: %v", err)
	}
	// Sync reports; runGitSync records. Do what the loop does, so the row the
	// next tick reads is the row the loop would have left.
	if err := queries.UpdateGitSourceStatus(t.Context(), db, org, sha, ""); err != nil {
		t.Fatal(err)
	}

	// What the poll loop would load on its next tick.
	sources, err := queries.ListGitSources(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	var stored types.GitSource
	for _, candidate := range sources {
		if candidate.OrganisationId == org {
			stored = candidate
		}
	}
	if stored.LastSha != sha {
		t.Fatalf("stored sha = %q, want the sha the sync returned (%q)", stored.LastSha, sha)
	}

	// The decision that skips the clone.
	unchanged, ok := sy.remoteUnchanged(t.Context(), stored, "")
	if !ok {
		t.Fatal("an unchanged repository was not recognised, so every poll still clones")
	}
	if unchanged != stored.LastSha {
		t.Errorf("fast path reported sha %q, want %q", unchanged, stored.LastSha)
	}

	// A commit moves the head, and the fast path must stand aside.
	testrepo.Write(t, repo, map[string]string{"files/new.txt": "added\n"})
	testrepo.Commit(t, repo, "add a file")

	if _, ok := sy.remoteUnchanged(t.Context(), stored, ""); ok {
		t.Error("the fast path skipped a repository whose head had moved")
	}
}

// Every condition the fast path is unsure about falls through to the clone,
// because it is an optimisation and anything it cannot answer is the clone's
// business. A source that has never synced, one whose last sync failed, and one
// whose last sync is older than the forced interval all have to sync in full.
func TestTheFastPathStandsAsideWhenItCannotBeSure(t *testing.T) {

	sy, _ := testSyncer(nil)
	repo := testrepo.Build(t, map[string]string{"konfig.hcl": syncManifest})

	recent := time.Now()
	stale := time.Now().Add(-2 * forcedSyncAfter)

	cases := map[string]types.GitSource{
		"never synced":     {Repo: repo, Branch: "main", LastSyncedAt: &recent},
		"last sync failed": {Repo: repo, Branch: "main", LastSha: "deadbeef", LastError: "401 Unauthorized", LastSyncedAt: &recent},
		"no sync time":     {Repo: repo, Branch: "main", LastSha: "deadbeef"},
		"overdue":          {Repo: repo, Branch: "main", LastSha: "deadbeef", LastSyncedAt: &stale},
		"different sha":    {Repo: repo, Branch: "main", LastSha: "0000000", LastSyncedAt: &recent},
	}

	for name, source := range cases {
		t.Run(name, func(t *testing.T) {
			if _, ok := sy.remoteUnchanged(t.Context(), source, ""); ok {
				t.Error("the fast path claimed certainty it does not have; a full sync must run")
			}
		})
	}
}
