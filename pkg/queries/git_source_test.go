package queries

import (
	"testing"
)

// A git source is the org's config repo, and its webhook secret is a capability:
// whoever holds it can make the controlplane clone and apply that repo. So the
// secret has to be issued once and then stay put across every later edit, and the
// lookup that turns a URL back into a source has to be exact rather than
// forgiving.

// One source per organisation - the column is UNIQUE - so setting it again is an
// edit, not a second source. The important part is what the edit does *not*
// touch: the webhook secret is baked into a URL an operator pasted into GitHub,
// and rotating it on every branch change would silently stop the pushes.
func TestPutGitSourceEditsInPlaceAndKeepsTheWebhookSecret(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_git_source_test")

	if err := PutGitSource(t.Context(), db, mine, "github.com/acme/config", "main"); err != nil {
		t.Fatal(err)
	}

	source, err := GetGitSource(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if source.Repo != "github.com/acme/config" || source.Branch != "main" {
		t.Errorf("source = %+v, want the one that was set", source)
	}
	if source.WebhookSecret == "" {
		t.Fatal("no webhook secret was issued: the org has no way to trigger a sync on push")
	}
	if source.LastSha != "" || source.LastError != "" || source.LastSyncedAt != nil {
		t.Errorf("a source that has never synced reports one: %+v", source)
	}

	secret := source.WebhookSecret

	if err := PutGitSource(t.Context(), db, mine, "github.com/acme/config", "production"); err != nil {
		t.Fatal(err)
	}
	if source, err = GetGitSource(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if source.Branch != "production" {
		t.Errorf("branch = %q, want the edited one", source.Branch)
	}
	if source.WebhookSecret != secret {
		t.Error("the webhook secret was rotated by an edit: the URL the operator configured on the forge stops working")
	}
}

// An empty branch means main. The API lets a caller omit it, and a source with no
// branch would clone nothing rather than defaulting to the obvious thing.
func TestPutGitSourceDefaultsTheBranch(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_git_source_branch_test")

	if err := PutGitSource(t.Context(), db, mine, "github.com/acme/config", ""); err != nil {
		t.Fatal(err)
	}

	source, err := GetGitSource(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if source.Branch != "main" {
		t.Errorf("branch = %q, want main", source.Branch)
	}
}

// The webhook lookup is unauthenticated - the secret in the URL is the whole
// credential - so it has to resolve exactly one source and refuse everything
// else. An empty secret must never match a source whose column defaulted to the
// empty string, which is what a deployment predating the column looks like.
func TestGitSourceByWebhookSecret(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_git_source_webhook_test")

	if err := PutGitSource(t.Context(), db, mine, "github.com/acme/config", "main"); err != nil {
		t.Fatal(err)
	}
	if err := PutGitSource(t.Context(), db, theirs, "github.com/other/config", "main"); err != nil {
		t.Fatal(err)
	}

	ours, err := GetGitSource(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}

	resolved, err := GitSourceByWebhookSecret(t.Context(), db, ours.WebhookSecret)
	if err != nil {
		t.Fatal(err)
	}
	if resolved.OrganisationId != mine {
		t.Errorf("the secret resolved to organisation %s, want %s", resolved.OrganisationId, mine)
	}

	t.Run("an empty secret matches nothing", func(t *testing.T) {
		if _, err := GitSourceByWebhookSecret(t.Context(), db, ""); err == nil {
			t.Error("an empty webhook secret resolved to a source: a legacy row with an empty column would be triggerable by anyone")
		}
	})

	t.Run("an unknown secret matches nothing", func(t *testing.T) {
		if _, err := GitSourceByWebhookSecret(t.Context(), db, "not-a-real-secret"); err == nil {
			t.Error("an unknown secret resolved to a source")
		}
	})
}

// Every org-scoped operation on a source refuses another organisation's, and
// reads refuse to invent one. "No git source configured" is a distinct answer
// from an error, and the console shows a setup prompt on it.
func TestGitSourceIsScopedAndReportsWhenAbsent(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_git_source_scope_test")

	if _, err := GetGitSource(t.Context(), db, mine); err == nil {
		t.Error("an organisation with no source reported one")
	}
	if err := SetGitSourceInstallation(t.Context(), db, mine, 42); err == nil {
		t.Error("an installation was recorded against a source that does not exist")
	}
	if err := DeleteGitSource(t.Context(), db, mine); err == nil {
		t.Error("deleting a source that is not there reported success")
	}

	if err := PutGitSource(t.Context(), db, mine, "github.com/acme/config", "main"); err != nil {
		t.Fatal(err)
	}

	if _, err := GetGitSource(t.Context(), db, theirs); err == nil {
		t.Error("another organisation read a git source")
	}
	if err := DeleteGitSource(t.Context(), db, theirs); err == nil {
		t.Error("another organisation deleted a git source")
	}
	if _, err := GetGitSource(t.Context(), db, mine); err != nil {
		t.Errorf("the source did not survive another organisation's delete: %v", err)
	}
}

// The sync outcome is what the console shows an operator when a push did not
// land. A failure has to be recorded as a failure and then cleared by the next
// success, or a repo that was fixed hours ago still reads as broken.
func TestUpdateGitSourceStatusRecordsAndClearsFailures(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_git_source_status_test")

	if err := PutGitSource(t.Context(), db, mine, "github.com/acme/config", "main"); err != nil {
		t.Fatal(err)
	}

	if err := UpdateGitSourceStatus(t.Context(), db, mine, "", "authentication failed"); err != nil {
		t.Fatal(err)
	}
	source, err := GetGitSource(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if source.LastError != "authentication failed" {
		t.Errorf("last error = %q, want the failure", source.LastError)
	}
	if source.LastSyncedAt == nil {
		t.Error("a failed attempt did not record when it happened: an operator cannot tell a stale failure from a fresh one")
	}

	if err := UpdateGitSourceStatus(t.Context(), db, mine, "abc123", ""); err != nil {
		t.Fatal(err)
	}
	if source, err = GetGitSource(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if source.LastSha != "abc123" {
		t.Errorf("last sha = %q, want the synced commit", source.LastSha)
	}
	if source.LastError != "" {
		t.Errorf("the previous failure survived a successful sync: %q", source.LastError)
	}
}

// The GitHub App installation is recorded against an existing source, because
// the operator sets the repo first and installs the app second. Recording one
// against nothing would leave an installation id no source can use.
func TestSetGitSourceInstallation(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_git_source_installation_test")

	if err := PutGitSource(t.Context(), db, mine, "github.com/acme/private", "main"); err != nil {
		t.Fatal(err)
	}

	source, err := GetGitSource(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if source.GithubInstallationId != 0 {
		t.Errorf("a fresh source reports installation %d, want none", source.GithubInstallationId)
	}

	if err := SetGitSourceInstallation(t.Context(), db, mine, 987654); err != nil {
		t.Fatal(err)
	}
	if source, err = GetGitSource(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if source.GithubInstallationId != 987654 {
		t.Errorf("installation = %d, want 987654", source.GithubInstallationId)
	}
	if source.Repo != "github.com/acme/private" {
		t.Errorf("recording the installation disturbed the repo: %q", source.Repo)
	}
}

// The poll loop reads every organisation's source, deliberately unscoped: it has
// no caller and no organisation of its own. It must return an empty slice rather
// than nil when nobody has configured one, since the loop ranges over it on every
// tick of a fresh deployment.
func TestListGitSourcesCoversEveryOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_git_source_all_test")

	sources, err := ListGitSources(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if sources == nil {
		t.Fatal("nil rather than an empty slice: the poll loop ranges over this every tick")
	}
	if len(sources) != 0 {
		t.Fatalf("a fresh deployment has %d sources", len(sources))
	}

	if err := PutGitSource(t.Context(), db, mine, "github.com/acme/config", "main"); err != nil {
		t.Fatal(err)
	}
	if err := PutGitSource(t.Context(), db, theirs, "github.com/other/config", "main"); err != nil {
		t.Fatal(err)
	}

	if sources, err = ListGitSources(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	if len(sources) != 2 {
		t.Errorf("the poll loop sees %d sources, want both organisations'", len(sources))
	}
}
