package main

import (
	"crypto/sha256"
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

	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/kontrolplane/konfig/pkg/middlewares"
)

const gitSyncInterval = 2 * time.Minute

// watchGitSources periodically syncs every org's git source into its file store.
// applyGitSourceEnv makes every org's git source match GIT_SOURCE_URL, so a
// self-hosted deployment is pointed at its config repo through the environment
// rather than a manual `git-source set`. It enforces the value: an org with no
// source gets one, and a stale or hand-edited repo/branch is corrected back to
// the env (a connected app installation and the webhook secret are preserved). It
// writes only when something differs, and is a no-op when GIT_SOURCE_URL is unset.
// Returns how many org sources changed. Single-fleet assumption: every org gets
// the same repo, so this suits a self-hosted deployment, not a multi-tenant one.
func (cp *Controlplane) applyGitSourceEnv() (int64, error) {

	repo := strings.TrimSpace(cp.authConfig.GitSourceURL)
	if repo == "" {
		return 0, nil
	}
	branch := cp.authConfig.GitSourceBranch
	if branch == "" {
		branch = "main"
	}

	// A non-zero installation id is enforced too; a zero one leaves whatever the
	// UI connect flow set in place, so env and manual connection can coexist.
	install := cp.authConfig.GitSourceInstallationId

	res, err := cp.authDB.Exec(`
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

// bootstrapGitSource applies GIT_SOURCE_URL once at startup, waiting for the first
// org to be seeded so the source is set promptly rather than only on the first
// sync poll. watchGitSources re-applies it every tick to cover orgs created after
// startup (a GitHub login mints a personal org).
func (cp *Controlplane) bootstrapGitSource() {

	if strings.TrimSpace(cp.authConfig.GitSourceURL) == "" {
		return
	}

	for attempt := 0; attempt < 30; attempt++ {
		var orgs int
		if err := cp.authDB.QueryRow(`SELECT COUNT(*) FROM organisations`).Scan(&orgs); err != nil {
			slog.Error("bootstrap git source: counting organisations failed", slog.Any("error", err))
			return
		}
		if orgs == 0 {
			time.Sleep(2 * time.Second) // wait for the org to be seeded
			continue
		}
		if n, err := cp.applyGitSourceEnv(); err != nil {
			slog.Error("bootstrap git source failed", slog.Any("error", err))
		} else if n > 0 {
			slog.Info("pointed org(s) at GIT_SOURCE_URL", slog.Int64("orgs", n))
		}
		return
	}
	slog.Warn("GIT_SOURCE_URL is set but no organisation appeared to bind it to")
}

// bootstrapAgentToken hands AGENT_ENROLMENT_TOKEN to an organisation that has no
// token of its own, so a stack whose agents carry that value out of the same
// .env enrol into this deployment's organisation with no console step. Agents
// re-resolve their organisation on every heartbeat, so one claimed later moves
// them within a beat — no restart. A no-op when the token is unset or already
// held by an organisation; retried for a while because the organisation may be
// created after startup (a first login mints one).
func (cp *Controlplane) bootstrapAgentToken() {

	token := strings.TrimSpace(cp.authConfig.AgentEnrolmentToken)
	if token == "" {
		return
	}

	for attempt := 0; attempt < 30; attempt++ {
		organisation, claimed, err := queries.ClaimAgentEnrolmentToken(cp.authDB, token)
		if err != nil {
			slog.Error("bootstrap agent token failed", slog.Any("error", err))
			return
		}
		if claimed {
			slog.Info("organisation claimed AGENT_ENROLMENT_TOKEN", slog.String("organisation", organisation))
			return
		}
		// Not claimed: either an organisation already holds the token (done, the
		// common case) or none exists yet to hold it.
		var holders int
		if err := cp.authDB.QueryRow(`SELECT COUNT(*) FROM organisations WHERE agent_token = $1`, token).Scan(&holders); err != nil {
			slog.Error("bootstrap agent token: counting holders failed", slog.Any("error", err))
			return
		}
		if holders > 0 {
			return
		}
		time.Sleep(2 * time.Second) // wait for an organisation to appear
	}
	// Not an error: on a fresh deployment nobody has signed in yet, and the
	// organisation minted by that first login claims the token as it is created.
	slog.Info("AGENT_ENROLMENT_TOKEN is set; waiting for a first login to bind it to an organisation")
}

func (cp *Controlplane) watchGitSources() {

	ticker := time.NewTicker(gitSyncInterval)
	defer ticker.Stop()

	for range ticker.C {
		if n, err := cp.applyGitSourceEnv(); err != nil {
			slog.Error("applying GIT_SOURCE_URL failed", slog.Any("error", err))
		} else if n > 0 {
			slog.Info("pointed org(s) at GIT_SOURCE_URL", slog.Int64("orgs", n))
		}

		sources, err := queries.ListGitSources(cp.authDB)
		if err != nil {
			slog.Error("listing git sources failed", slog.Any("error", err))
			continue
		}

		for _, source := range sources {
			cp.runGitSync(source)
		}
	}
}

// runGitSync syncs one source, records the outcome, and, when the sync changed
// anything, converges the org's online agents so a merged change rolls out
// immediately instead of waiting for the drift check.
func (cp *Controlplane) runGitSync(source types.GitSource) {

	sha, changed, err := cp.syncGitSource(source)

	syncError := ""
	if err != nil {
		syncError = err.Error()
		slog.Error("git sync failed", slog.Any("organisation_id", source.OrganisationId), slog.Any("error", err))
	}

	if updateErr := queries.UpdateGitSourceStatus(cp.authDB, source.OrganisationId, sha, syncError); updateErr != nil {
		slog.Error("recording git sync status failed", slog.Any("error", updateErr))
	}

	if err == nil && changed && cp.convergeOnSync {
		cp.convergeOrganisation(source.OrganisationId)
	}
}

// convergeOrganisation dispatches a partial converge to every online agent in
// the organisation. Partial dispatch diffs against the last dispatched state,
// so agents whose effective state did not change receive nothing.
func (cp *Controlplane) convergeOrganisation(org uuid.UUID) {

	agents, err := cp.storage.ListAgents()
	if err != nil {
		slog.Error("listing agents for converge on sync failed", slog.Any("error", err))
		return
	}

	for _, agent := range agents {
		if agent.OrganisationId != org || agent.Status != types.AgentStatusOnline {
			continue
		}
		cp.converge(agent.Id, dispatchPartial)
	}
}

// redirectToSource bounces the operator back to the source page with a status
// query param (connected=1 or error=<message>) that the UI surfaces as a toast,
// so a GitHub round-trip never lands them on a bare error page.
func (cp *Controlplane) redirectToSource(w http.ResponseWriter, r *http.Request, key, value string) {
	http.Redirect(w, r, cp.authConfig.FrontendURL+"/source?"+url.Values{key: {value}}.Encode(), http.StatusFound)
}

// githubAppInstall redirects the operator to install the GitHub App on their
// account. After install, GitHub returns them to githubAppSetup (the app's
// configured setup URL) with the new installation id.
func (cp *Controlplane) githubAppInstall(w http.ResponseWriter, r *http.Request) {

	if !cp.appConfigured() {
		cp.redirectToSource(w, r, "error", "no github app is configured on this controlplane (set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY)")
		return
	}

	installURL, err := cp.appInstallURL()
	if err != nil {
		cp.redirectToSource(w, r, "error", "could not resolve the github app install url")
		return
	}
	http.Redirect(w, r, installURL, http.StatusFound)
}

// githubAppSetup is GitHub's post-install redirect. It records the installation
// on the caller's git source so private syncs can clone with it, then returns
// the operator to the source page. Uninstalling (or any non-install action)
// clears the installation.
func (cp *Controlplane) githubAppSetup(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())

	installationId, err := strconv.ParseInt(r.URL.Query().Get("installation_id"), 10, 64)
	if err != nil {
		cp.redirectToSource(w, r, "error", "github did not return an installation id")
		return
	}

	if action := r.URL.Query().Get("setup_action"); action != "install" && action != "update" {
		installationId = 0
	}

	if err := queries.SetGitSourceInstallation(cp.authDB, organisationId, installationId); err != nil {
		cp.redirectToSource(w, r, "error", "configure a git source before connecting the github app")
		return
	}

	cp.redirectToSource(w, r, "connected", "1")
}

// syncGitSource shallow-clones the repo, reconciles the org file store to the
// repo's files/ directory (upload changed, prune removed: the repo is
// authoritative), and reconciles profiles/values/modules to konfig.hcl. It
// returns the synced commit sha and whether anything changed. The manifest is
// parsed before any write, so a broken repo leaves the org untouched. Syncs
// are serialised per org: a webhook-triggered sync cannot interleave with the
// poll loop's.
func (cp *Controlplane) syncGitSource(source types.GitSource) (string, bool, error) {

	lock, _ := cp.syncLocks.LoadOrStore(source.OrganisationId, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()

	dir, err := os.MkdirTemp("", "konfig-git-")
	if err != nil {
		return "", false, err
	}
	defer os.RemoveAll(dir)

	clone := exec.Command("git", "clone", "--depth", "1", "--branch", source.Branch, source.Repo, dir)

	// A private repo carries a GitHub App installation: fetch a short-lived token
	// and clone with it (via an env-passed auth header, so the token stays out of
	// the argv and the stored URL). Any token that still leaks into git's error
	// output is redacted before it reaches logs or the sync status.
	token := ""
	installationId := source.GithubInstallationId
	if installationId == 0 && cp.appConfigured() {
		// No recorded installation (e.g. the database was purged): resolve it from
		// the app itself by the repo's owner, and persist it so the UI shows the
		// connection and later syncs skip the lookup. Leaving it 0 (a public repo,
		// another forge, or the app not installed) just clones anonymously.
		if owner := githubOwner(source.Repo); owner != "" {
			if resolved, err := cp.installationForOwner(owner); err != nil {
				slog.Warn("could not resolve github app installation for repo", slog.String("repo", source.Repo), slog.Any("error", err))
			} else {
				installationId = resolved
				if err := queries.SetGitSourceInstallation(cp.authDB, source.OrganisationId, installationId); err != nil {
					slog.Warn("recording resolved github app installation failed", slog.Any("error", err))
				}
			}
		}
	}
	if installationId != 0 && cp.appConfigured() {
		installationToken, err := cp.installationTokenFor(installationId)
		if err != nil {
			return "", false, fmt.Errorf("github app token: %w", err)
		}
		token = installationToken
		clone.Env = append(os.Environ(), gitAuthHeaderEnv(token)...)
	}

	if output, err := clone.CombinedOutput(); err != nil {
		return "", false, fmt.Errorf("git clone: %s", redactToken(strings.TrimSpace(string(output)), token))
	}

	sha, err := gitHeadSha(dir)
	if err != nil {
		return "", false, err
	}

	uploads, err := gatherFiles(filepath.Join(dir, "files"))
	if err != nil {
		return sha, false, err
	}

	manifest, found, err := config.ParseManifest(dir)
	if err != nil {
		return sha, false, fmt.Errorf("parsing %s: %w", config.ManifestFile, err)
	}

	changed := false

	// Upload new or changed artifacts, then prune the ones the repo no longer
	// carries: files/ is authoritative, like the manifest.
	existing, err := queries.ListFiles(cp.authDB, source.OrganisationId)
	if err != nil {
		return sha, false, err
	}
	existingHash := map[string]string{}
	for _, artifact := range existing {
		existingHash[artifact.Name] = artifact.Hash
	}

	inRepo := map[string]bool{}
	for _, upload := range uploads {
		inRepo[upload.Name] = true
		if existingHash[upload.Name] == upload.Hash {
			continue
		}
		upload.OrganisationId = source.OrganisationId
		if _, err := queries.PutFile(cp.authDB, upload); err != nil {
			return sha, changed, fmt.Errorf("storing %q: %w", upload.Name, err)
		}
		changed = true
	}
	for name := range existingHash {
		if !inRepo[name] {
			if err := queries.DeleteFile(cp.authDB, source.OrganisationId, name); err != nil {
				return sha, changed, fmt.Errorf("pruning %q: %w", name, err)
			}
			changed = true
		}
	}

	if found {
		reconciled, err := cp.reconcileManifest(source.OrganisationId, manifest)
		if err != nil {
			return sha, changed, err
		}
		changed = changed || reconciled
	}

	slog.Info("git sync complete", slog.Any("organisation_id", source.OrganisationId), slog.Int("files", len(uploads)), slog.Int("profiles", len(manifest.Profiles)), slog.String("sha", sha[:min(7, len(sha))]), slog.Bool("changed", changed))
	return sha, changed, nil
}

// reconcileDeletes returns the ids of existing entries (keyed by name) that the
// manifest no longer declares — the ones to delete so git stays authoritative.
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

// reconcileManifest makes the org's profiles, values, modules, reactors,
// orchestrations, and schedules match the manifest: upsert by name, then delete
// any DB entry the manifest no longer declares. Git is authoritative, so this
// is the only writer of these objects. It reports whether anything actually
// changed (identical upserts are skipped). Orchestrations reconcile before
// schedules so a schedule's orchestration name resolves to a live id.
func (cp *Controlplane) reconcileManifest(org uuid.UUID, manifest config.Manifest) (bool, error) {

	changed := false

	profiles, err := cp.reconcileProfiles(org, manifest.Profiles)
	changed = changed || profiles
	if err != nil {
		return changed, err
	}

	values, err := cp.reconcileValues(org, manifest.Values)
	changed = changed || values
	if err != nil {
		return changed, err
	}

	modules, err := cp.reconcileModules(org, manifest.Modules)
	changed = changed || modules
	if err != nil {
		return changed, err
	}

	reactors, err := cp.reconcileReactors(org, manifest.Reactors)
	changed = changed || reactors
	if err != nil {
		return changed, err
	}

	orchestrations, orchestrationIds, err := cp.reconcileOrchestrations(org, manifest.Orchestrations)
	changed = changed || orchestrations
	if err != nil {
		return changed, err
	}

	schedules, err := cp.reconcileSchedules(org, manifest.Schedules, orchestrationIds)
	changed = changed || schedules
	if err != nil {
		return changed, err
	}

	sshHosts, err := cp.reconcileSSHHosts(org, manifest.SSHHosts)
	changed = changed || sshHosts
	return changed, err
}

// sshHostParams projects an SSH host onto its mutable fields (see profileParams).
func sshHostParams(h types.SSHHost) queries.UpdateSSHHostParams {
	return queries.UpdateSSHHostParams{Name: h.Name, Address: h.Address, User: h.User, Port: h.Port, Facts: h.Facts}
}

func (cp *Controlplane) reconcileSSHHosts(org uuid.UUID, desired []types.SSHHost) (bool, error) {

	existing, err := queries.ListSSHHosts(cp.authDB, org)
	if err != nil {
		return false, err
	}
	current := map[string]types.SSHHost{}
	ids := map[string]uuid.UUID{}
	for _, h := range existing {
		current[h.Name] = h
		ids[h.Name] = h.Id
	}

	changed := false
	declared := map[string]bool{}
	for _, h := range desired {
		declared[h.Name] = true
		if have, ok := current[h.Name]; ok {
			if reflect.DeepEqual(sshHostParams(have), sshHostParams(h)) {
				continue
			}
			err = queries.UpdateSSHHost(cp.authDB, have.Id, org, sshHostParams(h))
		} else {
			_, err = queries.CreateSSHHost(cp.authDB, queries.CreateSSHHostParams{
				OrganisationId: org, Name: h.Name, Address: h.Address, User: h.User, Port: h.Port, Facts: h.Facts,
			})
		}
		if err != nil {
			return changed, fmt.Errorf("ssh host %q: %w", h.Name, err)
		}
		changed = true
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteSSHHost(cp.authDB, id, org); err != nil {
			return changed, fmt.Errorf("deleting ssh host %s: %w", id, err)
		}
		changed = true
	}
	return changed, nil
}

// profileParams projects a profile onto its mutable fields, the shape both
// compared (to skip no-op updates) and written.
func profileParams(p types.Profile) queries.UpdateProfileParams {
	return queries.UpdateProfileParams{
		Name: p.Name, Selector: p.Selector, Document: p.Document, Includes: p.Includes, Priority: p.Priority,
	}
}

func (cp *Controlplane) reconcileProfiles(org uuid.UUID, desired []types.Profile) (bool, error) {

	existing, err := queries.ListProfiles(cp.authDB, org)
	if err != nil {
		return false, err
	}
	current := map[string]types.Profile{}
	ids := map[string]uuid.UUID{}
	for _, p := range existing {
		current[p.Name] = p
		ids[p.Name] = p.Id
	}

	changed := false
	declared := map[string]bool{}
	for _, p := range desired {
		declared[p.Name] = true
		if have, ok := current[p.Name]; ok {
			if reflect.DeepEqual(profileParams(have), profileParams(p)) {
				continue
			}
			err = queries.UpdateProfile(cp.authDB, have.Id, org, profileParams(p))
		} else {
			_, err = queries.CreateProfile(cp.authDB, queries.CreateProfileParams{
				OrganisationId: org, Name: p.Name, Selector: p.Selector, Document: p.Document, Includes: p.Includes, Priority: p.Priority,
			})
		}
		if err != nil {
			return changed, fmt.Errorf("profile %q: %w", p.Name, err)
		}
		changed = true
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteProfile(cp.authDB, id, org); err != nil {
			return changed, fmt.Errorf("deleting profile %s: %w", id, err)
		}
		changed = true
	}
	return changed, nil
}

// valueParams projects a value onto its mutable fields (see profileParams).
func valueParams(v types.Value) queries.UpdateValueParams {
	return queries.UpdateValueParams{Name: v.Name, Selector: v.Selector, Data: v.Data, Priority: v.Priority}
}

func (cp *Controlplane) reconcileValues(org uuid.UUID, desired []types.Value) (bool, error) {

	existing, err := queries.ListValues(cp.authDB, org)
	if err != nil {
		return false, err
	}
	current := map[string]types.Value{}
	ids := map[string]uuid.UUID{}
	for _, v := range existing {
		current[v.Name] = v
		ids[v.Name] = v.Id
	}

	changed := false
	declared := map[string]bool{}
	for _, v := range desired {
		declared[v.Name] = true
		if have, ok := current[v.Name]; ok {
			if reflect.DeepEqual(valueParams(have), valueParams(v)) {
				continue
			}
			err = queries.UpdateValue(cp.authDB, have.Id, org, valueParams(v))
		} else {
			_, err = queries.CreateValue(cp.authDB, queries.CreateValueParams{
				OrganisationId: org, Name: v.Name, Selector: v.Selector, Data: v.Data, Priority: v.Priority,
			})
		}
		if err != nil {
			return changed, fmt.Errorf("value %q: %w", v.Name, err)
		}
		changed = true
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteValue(cp.authDB, id, org); err != nil {
			return changed, fmt.Errorf("deleting value %s: %w", id, err)
		}
		changed = true
	}
	return changed, nil
}

// moduleParams projects a module onto its mutable fields (see profileParams).
func moduleParams(m types.Module) queries.UpdateModuleParams {
	return queries.UpdateModuleParams{Name: m.Name, Document: m.Document, Parameters: m.Parameters}
}

func (cp *Controlplane) reconcileModules(org uuid.UUID, desired []types.Module) (bool, error) {

	existing, err := queries.ListModules(cp.authDB, org)
	if err != nil {
		return false, err
	}
	current := map[string]types.Module{}
	ids := map[string]uuid.UUID{}
	for _, m := range existing {
		current[m.Name] = m
		ids[m.Name] = m.Id
	}

	changed := false
	declared := map[string]bool{}
	for _, m := range desired {
		declared[m.Name] = true
		if have, ok := current[m.Name]; ok {
			if reflect.DeepEqual(moduleParams(have), moduleParams(m)) {
				continue
			}
			err = queries.UpdateModule(cp.authDB, have.Id, org, moduleParams(m))
		} else {
			_, err = queries.CreateModule(cp.authDB, queries.CreateModuleParams{
				OrganisationId: org, Name: m.Name, Document: m.Document, Parameters: m.Parameters,
			})
		}
		if err != nil {
			return changed, fmt.Errorf("module %q: %w", m.Name, err)
		}
		changed = true
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteModule(cp.authDB, id, org); err != nil {
			return changed, fmt.Errorf("deleting module %s: %w", id, err)
		}
		changed = true
	}
	return changed, nil
}

// reactorParams projects a reactor onto its mutable fields (see profileParams).
func reactorParams(r types.Reactor) queries.UpdateReactorParams {
	return queries.UpdateReactorParams{
		Name: r.Name, Category: r.Category, Event: r.Event, Action: r.Action,
		Function: r.Function, Args: r.Args, WebhookURL: r.WebhookURL,
	}
}

func (cp *Controlplane) reconcileReactors(org uuid.UUID, desired []types.Reactor) (bool, error) {

	existing, err := queries.ListReactors(cp.authDB, org)
	if err != nil {
		return false, err
	}
	current := map[string]types.Reactor{}
	ids := map[string]uuid.UUID{}
	for _, r := range existing {
		current[r.Name] = r
		ids[r.Name] = r.Id
	}

	changed := false
	declared := map[string]bool{}
	for _, r := range desired {
		declared[r.Name] = true
		if have, ok := current[r.Name]; ok {
			if reflect.DeepEqual(reactorParams(have), reactorParams(r)) {
				continue
			}
			err = queries.UpdateReactor(cp.authDB, have.Id, org, reactorParams(r))
		} else {
			_, err = queries.CreateReactor(cp.authDB, queries.CreateReactorParams{
				OrganisationId: org, Name: r.Name, Category: r.Category, Event: r.Event,
				Action: r.Action, Function: r.Function, Args: r.Args, WebhookURL: r.WebhookURL,
			})
		}
		if err != nil {
			return changed, fmt.Errorf("reactor %q: %w", r.Name, err)
		}
		changed = true
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteReactor(cp.authDB, id, org); err != nil {
			return changed, fmt.Errorf("deleting reactor %s: %w", id, err)
		}
		changed = true
	}
	return changed, nil
}

// orchestrationShape is the comparable projection of an orchestration's
// mutable fields (see profileParams).
type orchestrationShape struct {
	Name  string
	Steps []types.Step
}

// reconcileOrchestrations reconciles the org's orchestrations and returns the
// name-to-id map of everything declared, for schedule target resolution.
func (cp *Controlplane) reconcileOrchestrations(org uuid.UUID, desired []types.Orchestration) (bool, map[string]uuid.UUID, error) {

	existing, err := queries.ListOrchestrations(cp.authDB, org)
	if err != nil {
		return false, nil, err
	}
	current := map[string]types.Orchestration{}
	ids := map[string]uuid.UUID{}
	for _, o := range existing {
		current[o.Name] = o
		ids[o.Name] = o.Id
	}

	changed := false
	declared := map[string]bool{}
	resolved := map[string]uuid.UUID{}
	for _, o := range desired {
		declared[o.Name] = true
		if have, ok := current[o.Name]; ok {
			resolved[o.Name] = have.Id
			if reflect.DeepEqual(orchestrationShape{have.Name, have.Steps}, orchestrationShape{o.Name, o.Steps}) {
				continue
			}
			err = queries.UpdateOrchestration(cp.authDB, have.Id, org, o.Name, o.Steps)
			if err != nil {
				return changed, nil, fmt.Errorf("orchestration %q: %w", o.Name, err)
			}
		} else {
			id, err := queries.CreateOrchestration(cp.authDB, queries.CreateOrchestrationParams{
				OrganisationId: org, Name: o.Name, Steps: o.Steps,
			})
			if err != nil {
				return changed, nil, fmt.Errorf("orchestration %q: %w", o.Name, err)
			}
			resolved[o.Name] = id
		}
		changed = true
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteOrchestration(cp.authDB, id, org); err != nil {
			return changed, nil, fmt.Errorf("deleting orchestration %s: %w", id, err)
		}
		changed = true
	}
	return changed, resolved, nil
}

// scheduleParams projects a schedule onto its mutable fields (see profileParams).
func scheduleParams(s types.Schedule) queries.UpdateScheduleParams {
	return queries.UpdateScheduleParams{Name: s.Name, Cron: s.Cron, Kind: s.Kind, Target: s.Target}
}

func (cp *Controlplane) reconcileSchedules(org uuid.UUID, desired []config.ManifestSchedule, orchestrations map[string]uuid.UUID) (bool, error) {

	existing, err := queries.ListSchedules(cp.authDB, org)
	if err != nil {
		return false, err
	}
	current := map[string]types.Schedule{}
	ids := map[string]uuid.UUID{}
	for _, s := range existing {
		current[s.Name] = s
		ids[s.Name] = s.Id
	}

	changed := false
	declared := map[string]bool{}
	for _, ms := range desired {
		s := ms.Schedule
		// The parser guarantees the referenced orchestration is declared in the
		// same manifest, so it resolves against the just-reconciled set.
		if ms.Orchestration != "" {
			s.Target = types.ScheduleTarget{OrchestrationId: orchestrations[ms.Orchestration].String()}
		}

		declared[s.Name] = true
		if have, ok := current[s.Name]; ok {
			if reflect.DeepEqual(scheduleParams(have), scheduleParams(s)) {
				continue
			}
			err = queries.UpdateSchedule(cp.authDB, have.Id, org, scheduleParams(s))
		} else {
			_, err = queries.CreateSchedule(cp.authDB, queries.CreateScheduleParams{
				OrganisationId: org, Name: s.Name, Cron: s.Cron, Kind: s.Kind, Target: s.Target,
			})
		}
		if err != nil {
			return changed, fmt.Errorf("schedule %q: %w", s.Name, err)
		}
		changed = true
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteSchedule(cp.authDB, id, org); err != nil {
			return changed, fmt.Errorf("deleting schedule %s: %w", id, err)
		}
		changed = true
	}
	return changed, nil
}

// maxRepoFileBytes caps one artifact synced from the config repo, matching the
// limit the upload API enforces (pkg/handlers/file.go) so the two paths into the
// file store agree. maxRepoTotalBytes caps a whole sync: content is held in
// memory (uploads plus each row's Content), so an unbounded repo is an OOM.
const (
	maxRepoFileBytes  = 10 << 20
	maxRepoTotalBytes = 100 << 20
)

// gatherFiles walks a repo's files/ directory and returns one upload per file,
// named by its path relative to files/ (slash-separated) and content-hashed. A
// missing files/ directory yields no uploads (nothing to sync).
//
// The checkout is untrusted input: anyone who can open a pull request chooses
// what is in it. Two things follow. Only regular files are read, because git
// restores a committed symlink with its target intact and following one would
// read whatever the controlplane can reach (its own environment, the master key,
// the GitHub App private key) and publish it to the org's file store. And size is
// bounded, because the content is buffered in memory.
func gatherFiles(filesDir string) ([]queries.PutFileParams, error) {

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

		// WalkDir reports entries with Lstat semantics, so a symlink is typed as
		// one here rather than as the file it points at. Skipped, not fatal: a
		// stray link is not config, and one bad entry should not block a fleet's
		// whole sync.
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
		// Oversized is an error rather than a skip: silently dropping it would
		// leave every `konfig://` reference to it resolving to nothing, so the
		// operator needs to see this in the sync status.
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

// gitHeadSha returns the checked-out commit sha of a cloned repo.
func gitHeadSha(dir string) (string, error) {
	cmd := exec.Command("git", "-C", dir, "rev-parse", "HEAD")
	output, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("git rev-parse: %s", strings.TrimSpace(string(output)))
	}
	return strings.TrimSpace(string(output)), nil
}

// syncGitSourceNow triggers an immediate sync of the caller's org git source.
func (cp *Controlplane) syncGitSourceNow(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationId == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	source, err := queries.GetGitSource(cp.authDB, organisationId)
	if err != nil {
		http.Error(w, "no git source configured", http.StatusNotFound)
		return
	}

	sha, changed, err := cp.syncGitSource(source)
	syncError := ""
	if err != nil {
		syncError = err.Error()
	}
	queries.UpdateGitSourceStatus(cp.authDB, organisationId, sha, syncError)

	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}

	if changed && cp.convergeOnSync {
		cp.convergeOrganisation(organisationId)
	}

	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(fmt.Sprintf(`{"status":"success","sha":%q,"changed":%v}`+"\n", sha, changed)))
}

// gitSourceWebhook triggers a sync when a config repo pushes. The URL path
// carries the org's webhook secret (a capability URL, so the endpoint needs no
// session; GET /git-source shows the secret to configure the forge with). The
// sync runs in the background and the request is acknowledged immediately,
// keeping webhook callers well inside their delivery timeouts.
func (cp *Controlplane) gitSourceWebhook(w http.ResponseWriter, r *http.Request) {

	source, err := queries.GitSourceByWebhookSecret(cp.authDB, mux.Vars(r)["secret"])
	if err != nil {
		http.Error(w, "unknown webhook", http.StatusNotFound)
		return
	}

	go cp.runGitSync(source)
	w.WriteHeader(http.StatusAccepted)
}
