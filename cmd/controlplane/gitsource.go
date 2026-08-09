package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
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
func (cp *Controlplane) watchGitSources() {

	ticker := time.NewTicker(gitSyncInterval)
	defer ticker.Stop()

	for range ticker.C {
		sources, err := queries.ListGitSources(cp.authDB)
		if err != nil {
			log.Printf("git sync: listing sources failed: %v", err)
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
		log.Printf("git sync for org %s failed: %v", source.OrganisationId, err)
	}

	if updateErr := queries.UpdateGitSourceStatus(cp.authDB, source.OrganisationId, sha, syncError); updateErr != nil {
		log.Printf("git sync: recording status failed: %v", updateErr)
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
		log.Printf("converge on sync: listing agents failed: %v", err)
		return
	}

	for _, agent := range agents {
		if agent.OrganisationID != org || agent.Status != types.AgentStatusOnline {
			continue
		}
		cp.converge(agent.ID, dispatchPartial)
	}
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
	if output, err := clone.CombinedOutput(); err != nil {
		return "", false, fmt.Errorf("git clone: %s", strings.TrimSpace(string(output)))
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

	log.Printf("git sync for org %s: %d files, %d profiles at %s (changed=%v)", source.OrganisationId, len(uploads), len(manifest.Profiles), sha[:min(7, len(sha))], changed)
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

// gatherFiles walks a repo's files/ directory and returns one upload per file,
// named by its path relative to files/ (slash-separated) and content-hashed. A
// missing files/ directory yields no uploads (nothing to sync).
func gatherFiles(filesDir string) ([]queries.PutFileParams, error) {

	if info, err := os.Stat(filesDir); err != nil || !info.IsDir() {
		return nil, nil
	}

	uploads := []queries.PutFileParams{}
	err := filepath.WalkDir(filesDir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}

		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}

		name, err := filepath.Rel(filesDir, path)
		if err != nil {
			return err
		}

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

	organisationID := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationID == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	source, err := queries.GetGitSource(cp.authDB, organisationID)
	if err != nil {
		http.Error(w, "no git source configured", http.StatusNotFound)
		return
	}

	sha, changed, err := cp.syncGitSource(source)
	syncError := ""
	if err != nil {
		syncError = err.Error()
	}
	queries.UpdateGitSourceStatus(cp.authDB, organisationID, sha, syncError)

	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}

	if changed && cp.convergeOnSync {
		cp.convergeOrganisation(organisationID)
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
