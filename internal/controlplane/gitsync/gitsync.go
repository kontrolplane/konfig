// Package gitsync makes an organisation's configuration match its git
// repository.
//
// Config lives in git and nowhere else: an org points at a repository, one
// konfig.hcl declares its profiles, values, modules, reactors, orchestrations,
// schedules and ssh inventory, and this package reconciles the organisation to
// match on every sync. None of it can be written over the API, so there is no
// second source of truth to drift from - delete a block and the object goes with
// it on the next sync.
//
// What a sync must not do is decide what happens next. Rolling a changed
// configuration out to the fleet, publishing the event, and invalidating the
// drift sweep's cache are all the controlplane's, reached through Fleet below.
// That is what keeps this package about git and reconciliation rather than about
// dispatch.
package gitsync

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"

	"github.com/kontrolplane/konfig/internal/controlplane/audit"
	"github.com/kontrolplane/konfig/internal/controlplane/githubapp"
	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// Fleet is what a sync needs from the rest of the controlplane once it has
// changed an organisation's configuration. Everything here happens *after* the
// reconcile and none of it is git's business, which is why it is an interface
// the controlplane satisfies rather than more of this package.
type Fleet interface {
	// ConvergeOrganisation rolls a changed configuration out to the
	// organisation's online agents and to its ssh inventory, so a merged change
	// applies immediately instead of waiting for the drift check.
	ConvergeOrganisation(ctx context.Context, organisationId uuid.UUID)

	// EmitEvent publishes a fleet event (config.synced, config.sync_failed).
	EmitEvent(category, name, agentId string, organisationId uuid.UUID, data map[string]interface{})

	// InvalidateConfigCache drops the drift sweep's cached profiles and values,
	// which a reconcile has just made stale.
	InvalidateConfigCache()

	// ObserveSync records one sync's outcome for /metrics. A rate rather than an
	// age gauge: a source failing every attempt and one failing intermittently
	// have the same age and very different causes.
	ObserveSync(err error)
}

// Syncer reconciles organisations against their git sources.
type Syncer struct {
	db     *sql.DB
	config variables.ServerServiceConfiguration
	app    *githubapp.App
	audit  audit.Recorder
	fleet  Fleet

	// convergeOnSync, when true, converges an org's online agents after a sync
	// that changed anything. CONVERGE_ON_SYNC=false disables it; the drift check
	// then applies changes.
	convergeOnSync bool

	// syncLocks serialises git syncs per organisation, so a webhook-triggered
	// sync cannot interleave with the poll loop's (two concurrent reconciles
	// could otherwise double-create objects).
	syncLocks sync.Map

	// background is the context for the work a syncer owns rather than the work
	// a request asks it for: the poll loop, the bootstraps, and the sync a
	// webhook starts and does not wait for. A context in a struct is usually a
	// smell, but that webhook sync outlives the request that triggered it, so
	// there is no caller left to carry one - and the alternative,
	// context.Background(), is a sync a shutdown cannot stop.
	background context.Context
}

// New returns a Syncer reconciling against db.
func New(background context.Context, db *sql.DB, cfg variables.ServerServiceConfiguration, app *githubapp.App, recorder audit.Recorder, fleet Fleet, convergeOnSync bool) *Syncer {
	return &Syncer{
		background:     background,
		db:             db,
		config:         cfg,
		app:            app,
		audit:          recorder,
		fleet:          fleet,
		convergeOnSync: convergeOnSync,
	}
}

const gitSyncInterval = 2 * time.Minute

// applyGitSourceEnv makes every org's git source match GIT_SOURCE_URL, so a
// self-hosted deployment is pointed at its config repo through the environment
// rather than a manual `git-source set`. It enforces the value: an org with no
// source gets one, and a stale or hand-edited repo or branch is corrected back
// to the env, preserving a connected app installation and the webhook secret. A
// non-zero installation id is enforced too; a zero one leaves whatever the UI
// connect flow set in place, so env and manual connection can coexist.
//
// It writes only when something differs, is a no-op when GIT_SOURCE_URL is
// unset, and returns how many org sources changed. Single-fleet assumption:
// every org gets the same repo, so this suits a self-hosted deployment rather
// than a multi-tenant one.
func (sy *Syncer) applyGitSourceEnv(ctx context.Context) (int64, error) {

	repo := strings.TrimSpace(sy.config.GitSourceURL)
	if repo == "" {
		return 0, nil
	}
	branch := sy.config.GitSourceBranch
	if branch == "" {
		branch = "main"
	}

	install := sy.config.GitSourceInstallationId

	res, err := sy.db.ExecContext(ctx, `
INSERT INTO git_sources (organisation_id, repo, branch, webhook_secret, github_installation_id)
SELECT o.id, $1, $2, gen_random_uuid()::text, $3
FROM organisations o
ON CONFLICT (organisation_id) DO UPDATE
   SET repo = EXCLUDED.repo,
       branch = EXCLUDED.branch,
       github_installation_id = CASE WHEN EXCLUDED.github_installation_id <> 0
                                     THEN EXCLUDED.github_installation_id
                                     ELSE git_sources.github_installation_id END,
       updated_at = CURRENT_TIMESTAMP
   WHERE git_sources.repo IS DISTINCT FROM EXCLUDED.repo
      OR git_sources.branch IS DISTINCT FROM EXCLUDED.branch
      OR (EXCLUDED.github_installation_id <> 0
          AND git_sources.github_installation_id IS DISTINCT FROM EXCLUDED.github_installation_id)`,
		repo, branch, install)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// BootstrapSource applies GIT_SOURCE_URL once at startup, waiting for the first
// org to be seeded so the source is set promptly rather than only on the first
// sync poll. Watch re-applies it every tick to cover orgs created after
// startup (a GitHub login mints a personal org).
func (sy *Syncer) BootstrapSource() {

	if strings.TrimSpace(sy.config.GitSourceURL) == "" {
		return
	}

	for attempt := 0; attempt < 30; attempt++ {
		var orgs int
		if err := sy.db.QueryRowContext(sy.background, `SELECT COUNT(*) FROM organisations`).Scan(&orgs); err != nil {
			slog.Error("bootstrap git source: counting organisations failed", slog.Any("error", err))
			return
		}
		if orgs == 0 {
			time.Sleep(2 * time.Second)
			continue
		}
		if n, err := sy.applyGitSourceEnv(sy.background); err != nil {
			slog.Error("bootstrap git source failed", slog.Any("error", err))
		} else if n > 0 {
			slog.Info("pointed org(s) at GIT_SOURCE_URL", slog.Int64("orgs", n))
		}
		return
	}
	slog.Warn("GIT_SOURCE_URL is set but no organisation appeared to bind it to")
}

// BootstrapAgentToken hands AGENT_ENROLMENT_TOKEN to an organisation that has no
// token of its own, so a stack whose agents carry that value out of the same
// .env enrol into this deployment's organisation with no console step. Agents
// re-resolve their organisation on every heartbeat, so one claimed later moves
// them within a beat, with no restart. A no-op when the token is unset or
// already held by an organisation; retried for a while because the organisation
// may be created after startup (a first login mints one).
// Failing to claim the token is not an error: either an organisation already
// holds it, which is the common case, or none exists yet, because on a fresh
// deployment nobody has signed in and the organisation minted by that first
// login claims the token as it is created.
func (sy *Syncer) BootstrapAgentToken() {

	token := strings.TrimSpace(sy.config.AgentEnrolmentToken)
	if token == "" {
		return
	}

	for attempt := 0; attempt < 30; attempt++ {
		organisation, claimed, err := queries.ClaimAgentEnrolmentToken(sy.background, sy.db, token)
		if err != nil {
			slog.Error("bootstrap agent token failed", slog.Any("error", err))
			return
		}
		if claimed {
			slog.Info("organisation claimed AGENT_ENROLMENT_TOKEN", slog.String("organisation", organisation))
			return
		}
		var holders int
		if err := sy.db.QueryRowContext(sy.background, `SELECT COUNT(*) FROM organisations WHERE agent_token = $1`, token).Scan(&holders); err != nil {
			slog.Error("bootstrap agent token: counting holders failed", slog.Any("error", err))
			return
		}
		if holders > 0 {
			return
		}
		time.Sleep(2 * time.Second)
	}
	slog.Info("AGENT_ENROLMENT_TOKEN is set; waiting for a first login to bind it to an organisation")
}

// Watch periodically syncs every org's git source into its file store, and
// re-applies GIT_SOURCE_URL every tick to cover organisations created after
// startup.
func (sy *Syncer) Watch() {

	ticker := time.NewTicker(gitSyncInterval)
	defer ticker.Stop()

	for range ticker.C {
		if n, err := sy.applyGitSourceEnv(sy.background); err != nil {
			slog.Error("applying GIT_SOURCE_URL failed", slog.Any("error", err))
		} else if n > 0 {
			slog.Info("pointed org(s) at GIT_SOURCE_URL", slog.Int64("orgs", n))
		}

		sources, err := queries.ListGitSources(sy.background, sy.db)
		if err != nil {
			slog.Error("listing git sources failed", slog.Any("error", err))
			continue
		}

		for _, source := range sources {
			// Guarded per source. panics.Go recovers at the top of the watcher
			// goroutine and then lets it exit, with nothing to restart it - so a
			// panic anywhere in one organisation's clone, parse or reconcile
			// ended git sync for every tenant while the process stayed up
			// serving the API. The converge path was given exactly this guard in
			// 5d1f582; the sync path was not.
			func() {
				defer panics.Guard("git sync for " + source.OrganisationId.String())
				sy.runGitSync(sy.background, source)
			}()
		}
	}
}

// runGitSync syncs one source, records the outcome, and, when the sync changed
// anything, converges the org's online agents so a merged change rolls out
// immediately instead of waiting for the drift check.
// Failures are counted as a rate rather than only aged by the gauge: a source
// failing every attempt and one failing intermittently have the same age and
// very different causes.
func (sy *Syncer) runGitSync(ctx context.Context, source types.GitSource) {

	sha, counts, err := sy.Sync(ctx, source)
	sy.fleet.ObserveSync(err)

	syncError := ""
	if err != nil {
		syncError = err.Error()
		slog.Error("git sync failed", slog.Any("organisation_id", source.OrganisationId), slog.Any("error", err))
	}

	if updateErr := queries.UpdateGitSourceStatus(ctx, sy.db, source.OrganisationId, sha, syncError); updateErr != nil {
		slog.Error("recording git sync status failed", slog.Any("error", updateErr))
	}

	sy.emitSyncEvent(source, sha, counts, err)

	if err == nil && counts.changed() && sy.convergeOnSync {
		sy.fleet.ConvergeOrganisation(ctx, source.OrganisationId)
	}
}

// reconcileCounts tallies what one reconcile pass did to one kind of object. A
// sync used to report a bare "something changed", which does not let an operator
// (or a webhook on the sync event) tell a one-line motd edit from a sync that
// deleted forty profiles, so each reconciler counts its own writes.
type reconcileCounts struct {
	Created int `json:"created,omitempty"`
	Updated int `json:"updated,omitempty"`
	Deleted int `json:"deleted,omitempty"`
}

// record tallies one write: a create when the object was absent, else an update.
func (c *reconcileCounts) record(created bool) {
	if created {
		c.Created++
		return
	}
	c.Updated++
}

// changed reports whether the pass wrote anything.
func (c reconcileCounts) changed() bool {
	return c.Created > 0 || c.Updated > 0 || c.Deleted > 0
}

// syncCounts is a whole sync's tally, keyed by kind ("files", "profiles", …).
// Kinds that did not change are left out, so the sync event names only what
// actually moved rather than a wall of zeros.
type syncCounts map[string]reconcileCounts

// add records one kind's tally, ignoring a kind that did not change.
func (s syncCounts) add(kind string, counts reconcileCounts) {
	if counts.changed() {
		s[kind] = counts
	}
}

// changed reports whether the sync wrote anything at all: the signal that the
// fleet's effective config moved and its agents should be converged.
func (s syncCounts) changed() bool {
	return len(s) > 0
}

// syncEventName names the event a sync outcome publishes as.
func syncEventName(syncErr error) string {
	if syncErr != nil {
		return "sync_failed"
	}
	return "synced"
}

// syncEventData is the payload of a config.synced / config.sync_failed event: the
// commit the fleet's config now comes from, and what the sync did with it.
//
// The repo URL is deliberately absent: it is the one field of a git source that
// can carry an embedded credential (https://user:token@host/...), and an org has
// exactly one source, so the event's org already identifies the repo. The error
// text is the same string stored in the sync status and shown in the console; the
// clone path redacts an installation token out of git's output before it becomes
// an error, so it does not reappear here.
func syncEventData(source types.GitSource, sha string, counts syncCounts, syncErr error) map[string]interface{} {

	data := map[string]interface{}{
		"branch":  source.Branch,
		"sha":     sha,
		"changed": counts.changed(),
	}
	if len(counts) > 0 {
		data["counts"] = counts
	}
	if syncErr != nil {
		data["error"] = syncErr.Error()
	}
	return data
}

// emitSyncEvent publishes the outcome of a git sync. Config lands on the fleet by
// sync, so this is the event the flagship reactor pattern needs: "config sync
// failed → webhook the on-call channel", or "config synced → post the commit".
//
// A successful no-op sync stays silent. Every org is polled every couple of
// minutes and almost every poll finds the same commit, so publishing those would
// bury the stream (and fire every `config` reactor) with the news that nothing
// happened. A failure always publishes: a source that has been failing for an
// hour is exactly what nobody notices.
func (sy *Syncer) emitSyncEvent(source types.GitSource, sha string, counts syncCounts, syncErr error) {

	if syncErr == nil && !counts.changed() {
		return
	}
	sy.fleet.EmitEvent("config", syncEventName(syncErr), "", source.OrganisationId, syncEventData(source, sha, counts, syncErr))
}

// redirectToSource bounces the operator back to the source page with a status
// query param (connected=1 or error=<message>) that the UI surfaces as a toast,
// so a GitHub round-trip never lands them on a bare error page.
func (sy *Syncer) redirectToSource(w http.ResponseWriter, r *http.Request, key, value string) {
	http.Redirect(w, r, sy.config.FrontendURL+"/source?"+url.Values{key: {value}}.Encode(), http.StatusFound)
}

// GithubAppInstallHandler redirects the operator to install the GitHub App on their
// account. After install, GitHub returns them to GithubAppSetupHandler (the app's
// configured setup URL) with the new installation id.
// Only a manager may bind an installation, for the same reason only a manager
// may set the git source: the installation is what the controlplane clones
// private config with. A state nonce rides the setup redirect so the callback
// can tell an install this browser just completed from a link somebody was
// sent.
func (sy *Syncer) GithubAppInstallHandler(w http.ResponseWriter, r *http.Request) {

	if !sy.app.Configured() {
		sy.redirectToSource(w, r, "error", "no github app is configured on this controlplane (set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY)")
		return
	}

	installURL, err := sy.app.InstallURL(r.Context())
	if err != nil {
		sy.redirectToSource(w, r, "error", "could not resolve the github app install url")
		return
	}

	if !sy.audit.RequireManager(w, r, types.AuditGitSourceSet, "github-app") {
		return
	}

	state, err := randomInstallState()
	if err != nil {
		sy.redirectToSource(w, r, "error", "could not start the github app install")
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     installStateCookie,
		Value:    state,
		Path:     "/",
		MaxAge:   600,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})

	separator := "?"
	if strings.Contains(installURL, "?") {
		separator = "&"
	}
	http.Redirect(w, r, installURL+separator+"state="+url.QueryEscape(state), http.StatusFound)
}

// installStateCookie carries the nonce between the install redirect and GitHub's
// setup callback.
const installStateCookie = "github_app_install_state"

// randomInstallState generates the nonce, the same shape the OAuth login uses.
func randomInstallState() (string, error) {

	buffer := make([]byte, 32)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}

	return base64.RawURLEncoding.EncodeToString(buffer), nil
}

// GithubAppSetupHandler is GitHub's post-install redirect. It records the installation
// on the caller's git source so private syncs can clone with it, then returns
// the operator to the source page. Uninstalling (or any non-install action)
// clears the installation.
// This was a GET that acted on the caller's organisation with no nonce and no
// role check, so a link was enough to rebind or clear somebody else's
// installation, and clearing it silently stops a private repo syncing. Both
// halves of the fix are here, and the state cookie is cleared either way so a
// nonce cannot be replayed.
//
// The id itself is verified, not merely the intent to bind one: the nonce
// proves this browser started the install but nothing about whose installation
// the id names, and a guessable integer plus a git source url was otherwise
// enough to have konfig clone through a stranger's. The check asks whether the
// installation can read this repository rather than whether it belongs to the
// caller, so one installation legitimately serving two konfig organisations
// passes for both while a stranger's fails. Clearing (id 0) skips it, because
// disconnecting must keep working whatever GitHub says.
func (sy *Syncer) GithubAppSetupHandler(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())

	if !sy.audit.RequireManager(w, r, types.AuditGitSourceSet, "github-app") {
		return
	}

	state, err := r.Cookie(installStateCookie)
	http.SetCookie(w, &http.Cookie{Name: installStateCookie, Value: "", Path: "/", MaxAge: -1, HttpOnly: true, SameSite: http.SameSiteLaxMode})
	if err != nil || state.Value == "" || state.Value != r.URL.Query().Get("state") {
		slog.Warn("github app setup rejected: state mismatch", slog.Any("organisation_id", organisationId))
		sy.redirectToSource(w, r, "error", "this github app install did not start here; try connecting it again from the source page")
		return
	}

	installationId, err := strconv.ParseInt(r.URL.Query().Get("installation_id"), 10, 64)
	if err != nil {
		sy.redirectToSource(w, r, "error", "github did not return an installation id")
		return
	}

	if action := r.URL.Query().Get("setup_action"); action != "install" && action != "update" {
		installationId = 0
	}

	if installationId != 0 {
		source, err := queries.GetGitSource(r.Context(), sy.db, organisationId)
		if err != nil {
			sy.redirectToSource(w, r, "error", "configure a git source before connecting the github app")
			return
		}
		if err := sy.app.InstallationCanRead(r.Context(), installationId, source.Repo); err != nil {
			slog.Warn("github app setup rejected: installation cannot read the source repo",
				slog.Any("organisation_id", organisationId),
				slog.Int64("installation_id", installationId),
				slog.Any("error", err))
			sy.audit.Request(r, types.AuditGitSourceSet, "github-app", types.AuditDenied,
				map[string]interface{}{"reason": "installation has no access to the source repository"})
			sy.redirectToSource(w, r, "error", err.Error())
			return
		}
	}

	if err := queries.SetGitSourceInstallation(r.Context(), sy.db, organisationId, installationId); err != nil {
		sy.redirectToSource(w, r, "error", "configure a git source before connecting the github app")
		return
	}

	sy.redirectToSource(w, r, "connected", "1")
}

// CloneTimeout bounds a clone of somebody else's git host. Generous, because a
// large repository over a slow link is real, and finite, because the sync loop
// cannot make progress while one clone hangs.
const CloneTimeout = 10 * time.Minute

// CloneCredential resolves the credential a clone of this source needs, and
// returns "" when it needs none (a public repo, another forge, or the app not
// installed). Shared by the sync loop and by a plan, so a private repo is
// plannable on exactly the terms it is syncable.
//
// The token is passed to git through an env auth header rather than the URL, so
// it stays out of the argv and out of the stored remote; anything that still
// leaks into git's error output goes through redactToken before it reaches a log
// or a status field.
// With no recorded installation, after a purged database say, it is resolved
// from the app itself by the repo's owner and persisted, so the UI shows the
// connection and later syncs skip the lookup.
//
// It takes the context the clone itself will run under, so the two calls to
// GitHub this can make are cancelled by whatever cancels the clone: a plan whose
// CI caller disconnected, or a sync that ran out of CloneTimeout. Minting a token
// for a clone nobody is going to wait for is work, and on the plan path it is
// work done while holding the organisation's plan lock.
func (sy *Syncer) CloneCredential(ctx context.Context, source types.GitSource) (string, error) {

	installationId := source.GithubInstallationId
	if installationId == 0 && sy.app.Configured() {
		if owner := githubapp.Owner(source.Repo); owner != "" {
			if resolved, err := sy.app.InstallationForOwner(ctx, owner); err != nil {
				slog.Warn("could not resolve github app installation for repo", slog.String("repo", source.Repo), slog.Any("error", err))
			} else {
				installationId = resolved
				if err := queries.SetGitSourceInstallation(ctx, sy.db, source.OrganisationId, installationId); err != nil {
					slog.Warn("recording resolved github app installation failed", slog.Any("error", err))
				}
			}
		}
	}

	if installationId == 0 || !sy.app.Configured() {
		return "", nil
	}

	token, err := sy.app.InstallationToken(ctx, installationId)
	if err != nil {
		return "", fmt.Errorf("github app token: %w", err)
	}
	return token, nil
}

// Sync shallow-clones the repo, reconciles the org file store to the
// repo's files/ directory (upload changed, prune removed: the repo is
// authoritative), and reconciles profiles/values/modules to konfig.hcl. It
// returns the synced commit sha and the per-kind tally of what it wrote (empty
// when the repo already matched). The manifest is parsed before any write, so a
// broken repo leaves the org untouched. Syncs are serialised per org: a
// webhook-triggered sync cannot interleave with the poll loop's.
// Counts are tallied as the sync goes, so one that fails halfway still reports
// the writes it did land. The clone is bounded: it reaches a host konfig does
// not control, over a protocol that can stall mid-transfer, on the sync loop's
// own goroutine, and unbounded one unresponsive forge stopped every org's
// config from reconciling. The config cache is invalidated before anything is
// rewritten, so a drift sweep in flight cannot keep serving what it read
// before. Artifacts are uploaded and then the ones the repo no longer carries
// are pruned: files/ is authoritative, like the manifest.
func (sy *Syncer) Sync(ctx context.Context, source types.GitSource) (string, syncCounts, error) {

	lock, _ := sy.syncLocks.LoadOrStore(source.OrganisationId, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()

	counts := syncCounts{}

	token, err := sy.CloneCredential(ctx, source)
	if err != nil {
		return "", counts, err
	}

	// Ask the remote what it has before cloning it.
	//
	// The loop ran every two minutes and did a full clone every time: temp dir,
	// TCP, TLS, auth, pack negotiation, pack written to disk, then a SHA-256 of
	// every file and a parse of the manifest and eight SELECTs to compare it all
	// against what was already there. On a repository whose head had not moved,
	// which is nearly always, that is 720 clones per organisation per day to
	// discover nothing. `source.LastSha` was already loaded and already stored;
	// nothing read it.
	//
	// It is a fast path, not the only path. A sync is forced every
	// forcedSyncAfter regardless, so a hand-edited database row, a file removed
	// from the store, or anything else that drifts on this side still converges
	// without waiting for somebody to push a commit. And a source whose last sync
	// failed is never fast-pathed: LastSha may be stale or blanked, and the whole
	// point is to retry it.
	// Returned like any other sync: the sha it is still on and no counts, so
	// runGitSync records the status, refreshes last_synced_at and skips the
	// converge exactly as it does for a clone that found nothing.
	if sha, ok := sy.remoteUnchanged(ctx, source, token); ok {
		return sha, counts, nil
	}

	dir, err := os.MkdirTemp("", "konfig-git-")
	if err != nil {
		return "", counts, err
	}
	defer os.RemoveAll(dir)

	cloneCtx, cancel := context.WithTimeout(ctx, CloneTimeout)
	defer cancel()

	clone := exec.CommandContext(cloneCtx, "git", "clone", "--depth", "1", "--no-tags", "--branch", source.Branch, source.Repo, dir)
	clone.WaitDelay = 10 * time.Second
	// Never prompt.
	//
	// clone.Env was set only when a token existed, so nothing ever told git not
	// to reach for interactive credentials - which is what "could not read
	// Username for 'https://github.com'" in the logs is. With a credential helper
	// or an attached terminal that path can block for the full CloneTimeout
	// instead of failing in a second, and because syncs are serial it blocks
	// every other organisation behind it.
	clone.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_ASKPASS=")
	if token != "" {
		clone.Env = append(clone.Env, githubapp.AuthHeaderEnv(token)...)
	}

	if output, err := clone.CombinedOutput(); err != nil {
		return "", counts, fmt.Errorf("git clone: %s", githubapp.RedactToken(strings.TrimSpace(string(output)), token))
	}

	sha, err := HeadSha(dir)
	if err != nil {
		return "", counts, err
	}

	// Invalidated only when the reconcile actually wrote something.
	//
	// A bare defer registered here fired on every sync that got as far as a sha,
	// including the unchanged ones - and Invalidate rebuilds the sweep cache from
	// scratch, so an unchanged sync every two minutes dropped a cache-clearing
	// grenade into whatever drift sweep was in flight and made it re-query and
	// re-parse every profile it had already loaded. With N git-backed orgs that
	// is ~2.5N flushes per sweep, which recovers most of the query load the cache
	// exists to remove.
	//
	// A deferred closure rather than a flag: syncCounts is a map, so the reconcile
	// below fills the same one this reads, and it is therefore still correct on
	// the partial-failure paths that wrote some objects before erroring.
	defer func() {
		if counts.changed() {
			sy.fleet.InvalidateConfigCache()
		}
	}()

	uploads, err := GatherFiles(filepath.Join(dir, "files"))
	if err != nil {
		return sha, counts, err
	}

	manifest, found, err := config.ParseManifest(dir)
	if err != nil {
		return sha, counts, fmt.Errorf("parsing %s: %w", config.ManifestFile, err)
	}

	files := reconcileCounts{}

	existing, err := queries.ListFiles(ctx, sy.db, source.OrganisationId)
	if err != nil {
		return sha, counts, err
	}
	existingHash := map[string]string{}
	for _, artifact := range existing {
		existingHash[artifact.Name] = artifact.Hash
	}

	inRepo := map[string]bool{}
	for _, upload := range uploads {
		inRepo[upload.Name] = true
		_, known := existingHash[upload.Name]
		if existingHash[upload.Name] == upload.Hash {
			continue
		}
		upload.OrganisationId = source.OrganisationId
		if _, err := queries.PutFile(ctx, sy.db, upload); err != nil {
			counts.add("files", files)
			return sha, counts, fmt.Errorf("storing %q: %w", upload.Name, err)
		}
		files.record(!known)
	}
	for name := range existingHash {
		if !inRepo[name] {
			if err := queries.DeleteFile(ctx, sy.db, source.OrganisationId, name); err != nil {
				counts.add("files", files)
				return sha, counts, fmt.Errorf("pruning %q: %w", name, err)
			}
			files.Deleted++
		}
	}
	counts.add("files", files)

	if found {
		if err := sy.reconcileManifestCounts(ctx, source.OrganisationId, manifest, counts); err != nil {
			return sha, counts, err
		}
	}

	// A sync that changed nothing is a debug line, not an info one.
	//
	// The layer above already got this right: emitSyncEvent stays silent on an
	// unchanged sync, with a comment saying publishing those would bury the
	// stream. The log never got the same treatment, so on a live deployment 100
	// of 110 lines were identical unchanged syncs - and the two that mattered, a
	// credential prompt and a 401, were invisible among them.
	attrs := []any{
		slog.Any("organisation_id", source.OrganisationId),
		slog.Int("files", len(uploads)),
		slog.Int("profiles", len(manifest.Profiles)),
		slog.String("sha", sha[:min(7, len(sha))]),
		slog.Any("counts", counts),
	}
	if counts.changed() {
		slog.Info("git sync applied a change", attrs...)
	} else {
		slog.Debug("git sync complete, nothing changed", attrs...)
	}
	return sha, counts, nil
}

// reconcileDeletes returns the ids of existing entries (keyed by name) that the
// manifest no longer declares: the ones to delete so git stays authoritative.
// This is the one dangerous step, so it is pure and unit-tested.
func reconcileDeletes(existing map[string]uuid.UUID, declared map[string]bool) []uuid.UUID {
	var deletes []uuid.UUID
	for name, id := range existing {
		if !declared[name] {
			deletes = append(deletes, id)
		}
	}
	return deletes
}

// ReconcileManifest makes the org's profiles, values, modules, reactors,
// orchestrations, and schedules match the manifest, reporting whether anything
// actually changed. See reconcileManifestCounts, which it wraps.
func (sy *Syncer) ReconcileManifest(ctx context.Context, org uuid.UUID, manifest config.Manifest) (bool, error) {

	counts := syncCounts{}
	err := sy.reconcileManifestCounts(ctx, org, manifest, counts)
	return counts.changed(), err
}

// reconcileManifestCounts is the reconcile pass: upsert by name, then delete any
// DB entry the manifest no longer declares. Git is authoritative, so this is the
// only writer of these objects. Identical upserts are skipped, so what it tallies
// into counts (per kind, one entry per kind that moved) is the real change set
// the sync event reports. Orchestrations reconcile before schedules so a
// schedule's orchestration name resolves to a live id.
func (sy *Syncer) reconcileManifestCounts(ctx context.Context, org uuid.UUID, manifest config.Manifest, counts syncCounts) error {

	profiles, err := sy.reconcileProfiles(ctx, org, manifest.Profiles)
	counts.add("profiles", profiles)
	if err != nil {
		return err
	}

	values, err := sy.reconcileValues(ctx, org, manifest.Values)
	counts.add("values", values)
	if err != nil {
		return err
	}

	modules, err := sy.reconcileModules(ctx, org, manifest.Modules)
	counts.add("modules", modules)
	if err != nil {
		return err
	}

	reactors, err := sy.reconcileReactors(ctx, org, manifest.Reactors)
	counts.add("reactors", reactors)
	if err != nil {
		return err
	}

	orchestrations, orchestrationIds, err := sy.reconcileOrchestrations(ctx, org, manifest.Orchestrations)
	counts.add("orchestrations", orchestrations)
	if err != nil {
		return err
	}

	schedules, err := sy.reconcileSchedules(ctx, org, manifest.Schedules, orchestrationIds)
	counts.add("schedules", schedules)
	if err != nil {
		return err
	}

	sshHosts, err := sy.reconcileSSHHosts(ctx, org, manifest.SSHHosts)
	counts.add("ssh_hosts", sshHosts)
	return err
}

// sshHostParams projects an SSH host onto its mutable fields (see profileParams).
func sshHostParams(h types.SSHHost) queries.UpdateSSHHostParams {
	return queries.UpdateSSHHostParams{Name: h.Name, Address: h.Address, User: h.User, Port: h.Port, Facts: h.Facts}
}

func (sy *Syncer) reconcileSSHHosts(ctx context.Context, org uuid.UUID, desired []types.SSHHost) (reconcileCounts, error) {

	counts := reconcileCounts{}

	existing, err := queries.ListSSHHosts(ctx, sy.db, org)
	if err != nil {
		return counts, err
	}
	current := map[string]types.SSHHost{}
	ids := map[string]uuid.UUID{}
	for _, h := range existing {
		current[h.Name] = h
		ids[h.Name] = h.Id
	}

	declared := map[string]bool{}
	for _, h := range desired {
		declared[h.Name] = true
		have, known := current[h.Name]
		if known {
			if reflect.DeepEqual(sshHostParams(have), sshHostParams(h)) {
				continue
			}
			err = queries.UpdateSSHHost(ctx, sy.db, have.Id, org, sshHostParams(h))
		} else {
			_, err = queries.CreateSSHHost(ctx, sy.db, queries.CreateSSHHostParams{
				OrganisationId: org, Name: h.Name, Address: h.Address, User: h.User, Port: h.Port, Facts: h.Facts,
			})
		}
		if err != nil {
			return counts, fmt.Errorf("ssh host %q: %w", h.Name, err)
		}
		counts.record(!known)
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteSSHHost(ctx, sy.db, id, org); err != nil {
			return counts, fmt.Errorf("deleting ssh host %s: %w", id, err)
		}
		counts.Deleted++
	}
	return counts, nil
}

// profileParams projects a profile onto its mutable fields, the shape both
// compared (to skip no-op updates) and written.
func profileParams(p types.Profile) queries.UpdateProfileParams {
	return queries.UpdateProfileParams{
		Name: p.Name, Selector: p.Selector, Document: p.Document, DocumentPath: p.DocumentPath, Includes: p.Includes, Priority: p.Priority,
	}
}

func (sy *Syncer) reconcileProfiles(ctx context.Context, org uuid.UUID, desired []types.Profile) (reconcileCounts, error) {

	counts := reconcileCounts{}

	existing, err := queries.ListProfiles(ctx, sy.db, org)
	if err != nil {
		return counts, err
	}
	current := map[string]types.Profile{}
	ids := map[string]uuid.UUID{}
	for _, p := range existing {
		current[p.Name] = p
		ids[p.Name] = p.Id
	}

	declared := map[string]bool{}
	for _, p := range desired {
		declared[p.Name] = true
		have, known := current[p.Name]
		if known {
			if reflect.DeepEqual(profileParams(have), profileParams(p)) {
				continue
			}
			err = queries.UpdateProfile(ctx, sy.db, have.Id, org, profileParams(p))
		} else {
			_, err = queries.CreateProfile(ctx, sy.db, queries.CreateProfileParams{
				OrganisationId: org, Name: p.Name, Selector: p.Selector, Document: p.Document, DocumentPath: p.DocumentPath, Includes: p.Includes, Priority: p.Priority,
			})
		}
		if err != nil {
			return counts, fmt.Errorf("profile %q: %w", p.Name, err)
		}
		counts.record(!known)
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteProfile(ctx, sy.db, id, org); err != nil {
			return counts, fmt.Errorf("deleting profile %s: %w", id, err)
		}
		counts.Deleted++
	}
	return counts, nil
}

// valueParams projects a value onto its mutable fields (see profileParams).
func valueParams(v types.Value) queries.UpdateValueParams {
	return queries.UpdateValueParams{Name: v.Name, Selector: v.Selector, Data: v.Data, Priority: v.Priority}
}

func (sy *Syncer) reconcileValues(ctx context.Context, org uuid.UUID, desired []types.Value) (reconcileCounts, error) {

	counts := reconcileCounts{}

	existing, err := queries.ListValues(ctx, sy.db, org)
	if err != nil {
		return counts, err
	}
	current := map[string]types.Value{}
	ids := map[string]uuid.UUID{}
	for _, v := range existing {
		current[v.Name] = v
		ids[v.Name] = v.Id
	}

	declared := map[string]bool{}
	for _, v := range desired {
		declared[v.Name] = true
		have, known := current[v.Name]
		if known {
			if reflect.DeepEqual(valueParams(have), valueParams(v)) {
				continue
			}
			err = queries.UpdateValue(ctx, sy.db, have.Id, org, valueParams(v))
		} else {
			_, err = queries.CreateValue(ctx, sy.db, queries.CreateValueParams{
				OrganisationId: org, Name: v.Name, Selector: v.Selector, Data: v.Data, Priority: v.Priority,
			})
		}
		if err != nil {
			return counts, fmt.Errorf("value %q: %w", v.Name, err)
		}
		counts.record(!known)
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteValue(ctx, sy.db, id, org); err != nil {
			return counts, fmt.Errorf("deleting value %s: %w", id, err)
		}
		counts.Deleted++
	}
	return counts, nil
}

// moduleParams projects a module onto its mutable fields (see profileParams).
func moduleParams(m types.Module) queries.UpdateModuleParams {
	return queries.UpdateModuleParams{Name: m.Name, Document: m.Document, DocumentPath: m.DocumentPath, Parameters: m.Parameters}
}

func (sy *Syncer) reconcileModules(ctx context.Context, org uuid.UUID, desired []types.Module) (reconcileCounts, error) {

	counts := reconcileCounts{}

	existing, err := queries.ListModules(ctx, sy.db, org)
	if err != nil {
		return counts, err
	}
	current := map[string]types.Module{}
	ids := map[string]uuid.UUID{}
	for _, m := range existing {
		current[m.Name] = m
		ids[m.Name] = m.Id
	}

	declared := map[string]bool{}
	for _, m := range desired {
		declared[m.Name] = true
		have, known := current[m.Name]
		if known {
			if reflect.DeepEqual(moduleParams(have), moduleParams(m)) {
				continue
			}
			err = queries.UpdateModule(ctx, sy.db, have.Id, org, moduleParams(m))
		} else {
			_, err = queries.CreateModule(ctx, sy.db, queries.CreateModuleParams{
				OrganisationId: org, Name: m.Name, Document: m.Document, DocumentPath: m.DocumentPath, Parameters: m.Parameters,
			})
		}
		if err != nil {
			return counts, fmt.Errorf("module %q: %w", m.Name, err)
		}
		counts.record(!known)
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteModule(ctx, sy.db, id, org); err != nil {
			return counts, fmt.Errorf("deleting module %s: %w", id, err)
		}
		counts.Deleted++
	}
	return counts, nil
}

// reactorParams projects a reactor onto its mutable fields (see profileParams).
func reactorParams(r types.Reactor) queries.UpdateReactorParams {
	return queries.UpdateReactorParams{
		Name: r.Name, Category: r.Category, Event: r.Event, Action: r.Action,
		Function: r.Function, Args: r.Args, WebhookURL: r.WebhookURL,
	}
}

func (sy *Syncer) reconcileReactors(ctx context.Context, org uuid.UUID, desired []types.Reactor) (reconcileCounts, error) {

	counts := reconcileCounts{}

	existing, err := queries.ListReactors(ctx, sy.db, org)
	if err != nil {
		return counts, err
	}
	current := map[string]types.Reactor{}
	ids := map[string]uuid.UUID{}
	for _, r := range existing {
		current[r.Name] = r
		ids[r.Name] = r.Id
	}

	declared := map[string]bool{}
	for _, r := range desired {
		declared[r.Name] = true
		have, known := current[r.Name]
		if known {
			if reflect.DeepEqual(reactorParams(have), reactorParams(r)) {
				continue
			}
			err = queries.UpdateReactor(ctx, sy.db, have.Id, org, reactorParams(r))
		} else {
			_, err = queries.CreateReactor(ctx, sy.db, queries.CreateReactorParams{
				OrganisationId: org, Name: r.Name, Category: r.Category, Event: r.Event,
				Action: r.Action, Function: r.Function, Args: r.Args, WebhookURL: r.WebhookURL,
			})
		}
		if err != nil {
			return counts, fmt.Errorf("reactor %q: %w", r.Name, err)
		}
		counts.record(!known)
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteReactor(ctx, sy.db, id, org); err != nil {
			return counts, fmt.Errorf("deleting reactor %s: %w", id, err)
		}
		counts.Deleted++
	}
	return counts, nil
}

// orchestrationShape is the comparable projection of an orchestration's
// mutable fields (see profileParams).
type orchestrationShape struct {
	Name  string
	Steps []types.Step
}

// reconcileOrchestrations reconciles the org's orchestrations and returns the
// name-to-id map of everything declared, for schedule target resolution.
func (sy *Syncer) reconcileOrchestrations(ctx context.Context, org uuid.UUID, desired []types.Orchestration) (reconcileCounts, map[string]uuid.UUID, error) {

	counts := reconcileCounts{}

	existing, err := queries.ListOrchestrations(ctx, sy.db, org)
	if err != nil {
		return counts, nil, err
	}
	current := map[string]types.Orchestration{}
	ids := map[string]uuid.UUID{}
	for _, o := range existing {
		current[o.Name] = o
		ids[o.Name] = o.Id
	}

	declared := map[string]bool{}
	resolved := map[string]uuid.UUID{}
	for _, o := range desired {
		declared[o.Name] = true
		have, known := current[o.Name]
		if known {
			resolved[o.Name] = have.Id
			if reflect.DeepEqual(orchestrationShape{have.Name, have.Steps}, orchestrationShape{o.Name, o.Steps}) {
				continue
			}
			err = queries.UpdateOrchestration(ctx, sy.db, have.Id, org, o.Name, o.Steps)
			if err != nil {
				return counts, nil, fmt.Errorf("orchestration %q: %w", o.Name, err)
			}
		} else {
			id, err := queries.CreateOrchestration(ctx, sy.db, queries.CreateOrchestrationParams{
				OrganisationId: org, Name: o.Name, Steps: o.Steps,
			})
			if err != nil {
				return counts, nil, fmt.Errorf("orchestration %q: %w", o.Name, err)
			}
			resolved[o.Name] = id
		}
		counts.record(!known)
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteOrchestration(ctx, sy.db, id, org); err != nil {
			return counts, nil, fmt.Errorf("deleting orchestration %s: %w", id, err)
		}
		counts.Deleted++
	}
	return counts, resolved, nil
}

// scheduleParams projects a schedule onto its mutable fields (see profileParams).
func scheduleParams(s types.Schedule) queries.UpdateScheduleParams {
	return queries.UpdateScheduleParams{Name: s.Name, Cron: s.Cron, Kind: s.Kind, Target: s.Target}
}

// reconcileSchedules writes the manifest's schedules. The parser guarantees a
// referenced orchestration is declared in the same manifest, so it resolves
// against the just-reconciled set.
func (sy *Syncer) reconcileSchedules(ctx context.Context, org uuid.UUID, desired []config.ManifestSchedule, orchestrations map[string]uuid.UUID) (reconcileCounts, error) {

	counts := reconcileCounts{}

	existing, err := queries.ListSchedules(ctx, sy.db, org)
	if err != nil {
		return counts, err
	}
	current := map[string]types.Schedule{}
	ids := map[string]uuid.UUID{}
	for _, s := range existing {
		current[s.Name] = s
		ids[s.Name] = s.Id
	}

	declared := map[string]bool{}
	for _, ms := range desired {
		s := ms.Schedule
		if ms.Orchestration != "" {
			s.Target = types.ScheduleTarget{OrchestrationId: orchestrations[ms.Orchestration].String()}
		}

		declared[s.Name] = true
		have, known := current[s.Name]
		if known {
			if reflect.DeepEqual(scheduleParams(have), scheduleParams(s)) {
				continue
			}
			err = queries.UpdateSchedule(ctx, sy.db, have.Id, org, scheduleParams(s))
		} else {
			_, err = queries.CreateSchedule(ctx, sy.db, queries.CreateScheduleParams{
				OrganisationId: org, Name: s.Name, Cron: s.Cron, Kind: s.Kind, Target: s.Target,
			})
		}
		if err != nil {
			return counts, fmt.Errorf("schedule %q: %w", s.Name, err)
		}
		counts.record(!known)
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteSchedule(ctx, sy.db, id, org); err != nil {
			return counts, fmt.Errorf("deleting schedule %s: %w", id, err)
		}
		counts.Deleted++
	}
	return counts, nil
}

// maxRepoFileBytes caps one artifact synced from the config repo, matching the
// limit the upload API enforces (pkg/handlers/file.go) so the two paths into the
// file store agree. maxRepoTotalBytes caps a whole sync: content is held in
// memory (uploads plus each row's Content), so an unbounded repo is an OOM.
const (
	maxRepoFileBytes  = 10 << 20
	maxRepoTotalBytes = 100 << 20
)

// GatherFiles walks a repo's files/ directory and returns one upload per file,
// named by its path relative to files/ (slash-separated) and content-hashed. A
// missing files/ directory yields no uploads (nothing to sync).
//
// The checkout is untrusted input: anyone who can open a pull request chooses
// what is in it. Two things follow. Only regular files are read, because git
// restores a committed symlink with its target intact and following one would
// read whatever the controlplane can reach (its own environment, the master key,
// the GitHub App private key) and publish it to the org's file store. And size is
// bounded, because the content is buffered in memory.
// WalkDir reports entries with Lstat semantics, so a symlink is typed as one
// rather than as the file it points at, and is skipped rather than fatal: a
// stray link is not config, and one bad entry should not block a fleet's whole
// sync. An oversized file is an error rather than a skip, because silently
// dropping it would leave every `konfig://` reference to it resolving to
// nothing, which the operator needs to see in the sync status.
func GatherFiles(filesDir string) ([]queries.PutFileParams, error) {

	if info, err := os.Stat(filesDir); err != nil || !info.IsDir() {
		return nil, nil
	}

	uploads := []queries.PutFileParams{}
	total := int64(0)
	err := filepath.WalkDir(filesDir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}

		name, err := filepath.Rel(filesDir, path)
		if err != nil {
			return err
		}

		if !entry.Type().IsRegular() {
			slog.Warn("skipping a non-regular file in the config repo",
				slog.String("file", filepath.ToSlash(name)),
				slog.String("type", entry.Type().String()))
			return nil
		}

		info, err := entry.Info()
		if err != nil {
			return err
		}
		if info.Size() > maxRepoFileBytes {
			return fmt.Errorf("file %q is %d bytes, over the %d-byte limit",
				filepath.ToSlash(name), info.Size(), maxRepoFileBytes)
		}
		if total+info.Size() > maxRepoTotalBytes {
			return fmt.Errorf("files/ exceeds the %d-byte total limit at %q",
				maxRepoTotalBytes, filepath.ToSlash(name))
		}

		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		total += int64(len(content))

		sum := sha256.Sum256(content)
		uploads = append(uploads, queries.PutFileParams{
			Name:    filepath.ToSlash(name),
			Hash:    hex.EncodeToString(sum[:]),
			Size:    int64(len(content)),
			Content: content,
		})
		return nil
	})
	if err != nil {
		return nil, err
	}

	return uploads, nil
}

// HeadSha returns the checked-out commit sha of a cloned repo.
func HeadSha(dir string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "git", "-C", dir, "rev-parse", "HEAD")
	output, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("git rev-parse: %s", strings.TrimSpace(string(output)))
	}
	return strings.TrimSpace(string(output)), nil
}

// SyncNowHandler triggers an immediate sync of the caller's org git source.
// A sync rewrites every profile, value, module, reactor, orchestration and
// schedule in the organisation and prunes what the repo dropped, so "who pulled
// which commit" is exactly the question after a fleet changes shape. The sha
// and per-kind counts go in the audit detail; the repo url does not, since it
// can carry an embedded credential. The sync is put on the event stream like a
// polled one: the reactor or console does not care which loop noticed the
// commit.
func (sy *Syncer) SyncNowHandler(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationId == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	source, err := queries.GetGitSource(r.Context(), sy.db, organisationId)
	if err != nil {
		http.Error(w, "no git source configured", http.StatusNotFound)
		return
	}

	sha, counts, err := sy.Sync(r.Context(), source)
	// Observed like the poll loop's syncs. This one was not, so the console's
	// "sync now" button - which is precisely what an operator presses while
	// debugging a failing source - produced no metric at all, and a deployment
	// recovering through the UI looked from /metrics like one that had stopped
	// syncing.
	sy.fleet.ObserveSync(err)
	syncError := ""
	if err != nil {
		syncError = err.Error()
	}
	queries.UpdateGitSourceStatus(r.Context(), sy.db, organisationId, sha, syncError)

	outcome := types.AuditSuccess
	detail := map[string]interface{}{"sha": sha, "changed": counts.changed()}
	if err != nil {
		outcome = types.AuditFailure
		detail["error"] = err.Error()
	}
	sy.audit.Request(r, types.AuditGitSourceSync, source.Branch, outcome, detail)

	sy.emitSyncEvent(source, sha, counts, err)

	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}

	if counts.changed() && sy.convergeOnSync {
		sy.fleet.ConvergeOrganisation(r.Context(), organisationId)
	}

	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(fmt.Sprintf(`{"status":"success","sha":%q,"changed":%v}`+"\n", sha, counts.changed())))
}

// WebhookHandler triggers a sync when a config repo pushes. The URL path
// carries the org's webhook secret (a capability URL, so the endpoint needs no
// session; GET /git-source shows the secret to configure the forge with). The
// sync runs in the background and the request is acknowledged immediately,
// keeping webhook callers well inside their delivery timeouts.
// It is attributed to the webhook rather than to a user: nobody is signed in on
// a forge push, and recording it as system would hide that an outside caller
// with the capability URL can start this.
func (sy *Syncer) WebhookHandler(w http.ResponseWriter, r *http.Request) {

	source, err := queries.GitSourceByWebhookSecret(r.Context(), sy.db, mux.Vars(r)["secret"])
	if err != nil {
		http.Error(w, "unknown webhook", http.StatusNotFound)
		return
	}

	sy.audit.Machine(r.Context(), source.OrganisationId, types.ActorWebhook, "git-source webhook",
		types.AuditGitSourceSync, source.Branch, nil)

	panics.Go("git sync from webhook", func() { sy.runGitSync(sy.background, source) })
	w.WriteHeader(http.StatusAccepted)
}

// forcedSyncAfter is how long a source may go without a full sync, however
// still its repository is.
//
// The ls-remote fast path answers "has the repository moved", which is not quite
// the same question as "does the database still match the repository". Anything
// that drifts on this side - a file deleted from the store, a row edited by
// hand, a reconcile that half-failed - would otherwise wait for somebody to push
// a commit. An hour bounds that without giving back the 720-clones-a-day this
// exists to stop.
const forcedSyncAfter = time.Hour

// lsRemoteTimeout bounds the fast path's own request. Much shorter than
// CloneTimeout: this is one round trip that transfers a line of text, and a
// remote too slow to answer it should fall through to the clone rather than hold
// the whole fleet's sync loop.
const lsRemoteTimeout = 30 * time.Second

// remoteUnchanged reports the remote's head sha and whether the full sync can be
// skipped for it.
//
// Every condition here is a reason to fall through to the clone rather than to
// fail: the fast path is an optimisation, and anything it is unsure about is the
// clone's business. A false return with an empty sha means "no opinion".
func (sy *Syncer) remoteUnchanged(ctx context.Context, source types.GitSource, token string) (string, bool) {

	// Nothing to compare against, or the last attempt did not work.
	if source.LastSha == "" || source.LastError != "" || source.LastSyncedAt == nil {
		return "", false
	}
	if time.Since(*source.LastSyncedAt) > forcedSyncAfter {
		return "", false
	}

	lsCtx, cancel := context.WithTimeout(ctx, lsRemoteTimeout)
	defer cancel()

	lsRemote := exec.CommandContext(lsCtx, "git", "ls-remote", "--heads", source.Repo, "refs/heads/"+source.Branch)
	lsRemote.WaitDelay = 10 * time.Second
	lsRemote.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_ASKPASS=")
	if token != "" {
		lsRemote.Env = append(lsRemote.Env, githubapp.AuthHeaderEnv(token)...)
	}

	output, err := lsRemote.Output()
	if err != nil {
		return "", false
	}

	// "<sha>\trefs/heads/<branch>". No line at all means the branch is gone,
	// which the clone should report properly rather than this skipping over.
	sha, _, found := strings.Cut(strings.TrimSpace(string(output)), "\t")
	if !found || sha == "" {
		return "", false
	}

	// LastSha is the abbreviated form HeadSha produces, so compare on that.
	if !strings.HasPrefix(sha, source.LastSha) {
		return "", false
	}
	return source.LastSha, true
}
