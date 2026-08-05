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
	"strings"
	"time"

	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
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

// runGitSync syncs one source and records the outcome, logging on failure.
func (cp *Controlplane) runGitSync(source types.GitSource) {

	sha, err := cp.syncGitSource(source)

	syncError := ""
	if err != nil {
		syncError = err.Error()
		log.Printf("git sync for org %s failed: %v", source.OrganisationId, err)
	}

	if updateErr := queries.UpdateGitSourceStatus(cp.authDB, source.OrganisationId, sha, syncError); updateErr != nil {
		log.Printf("git sync: recording status failed: %v", updateErr)
	}
}

// syncGitSource shallow-clones the repo and uploads every file under its files/
// directory into the org file store, keyed by path relative to files/. It
// returns the synced commit sha. ponytail: additive: files removed from the
// repo are left in the store until deleted explicitly.
func (cp *Controlplane) syncGitSource(source types.GitSource) (string, error) {

	dir, err := os.MkdirTemp("", "konfig-git-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)

	clone := exec.Command("git", "clone", "--depth", "1", "--branch", source.Branch, source.Repo, dir)
	if output, err := clone.CombinedOutput(); err != nil {
		return "", fmt.Errorf("git clone: %s", strings.TrimSpace(string(output)))
	}

	sha, err := gitHeadSha(dir)
	if err != nil {
		return "", err
	}

	uploads, err := gatherFiles(filepath.Join(dir, "files"))
	if err != nil {
		return sha, err
	}

	for _, upload := range uploads {
		upload.OrganisationId = source.OrganisationId
		if _, err := queries.PutFile(cp.authDB, upload); err != nil {
			return sha, fmt.Errorf("storing %q: %w", upload.Name, err)
		}
	}

	// Reconcile the org's profiles/values/modules to match konfig.hcl. Parsing
	// happens before any delete, so a broken manifest records an error and
	// leaves existing config untouched rather than wiping it.
	manifest, found, err := config.ParseManifest(dir)
	if err != nil {
		return sha, fmt.Errorf("parsing %s: %w", config.ManifestFile, err)
	}
	if found {
		if err := cp.reconcileManifest(source.OrganisationId, manifest); err != nil {
			return sha, err
		}
	}

	log.Printf("git sync for org %s: %d files, %d profiles at %s", source.OrganisationId, len(uploads), len(manifest.Profiles), sha[:min(7, len(sha))])
	return sha, nil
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

// reconcileManifest makes the org's profiles, values, and modules match the
// manifest: upsert by name, then delete any DB entry the manifest no longer
// declares. Git is authoritative, so this is the only writer of these objects.
func (cp *Controlplane) reconcileManifest(org uuid.UUID, manifest config.Manifest) error {

	if err := cp.reconcileProfiles(org, manifest.Profiles); err != nil {
		return err
	}
	if err := cp.reconcileValues(org, manifest.Values); err != nil {
		return err
	}
	return cp.reconcileModules(org, manifest.Modules)
}

func (cp *Controlplane) reconcileProfiles(org uuid.UUID, desired []types.Profile) error {

	existing, err := queries.ListProfiles(cp.authDB, org)
	if err != nil {
		return err
	}
	ids := map[string]uuid.UUID{}
	for _, p := range existing {
		ids[p.Name] = p.Id
	}

	declared := map[string]bool{}
	for _, p := range desired {
		declared[p.Name] = true
		if id, ok := ids[p.Name]; ok {
			err = queries.UpdateProfile(cp.authDB, id, org, queries.UpdateProfileParams{
				Name: p.Name, Selector: p.Selector, Document: p.Document, Includes: p.Includes, Priority: p.Priority,
			})
		} else {
			_, err = queries.CreateProfile(cp.authDB, queries.CreateProfileParams{
				OrganisationId: org, Name: p.Name, Selector: p.Selector, Document: p.Document, Includes: p.Includes, Priority: p.Priority,
			})
		}
		if err != nil {
			return fmt.Errorf("profile %q: %w", p.Name, err)
		}
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteProfile(cp.authDB, id, org); err != nil {
			return fmt.Errorf("deleting profile %s: %w", id, err)
		}
	}
	return nil
}

func (cp *Controlplane) reconcileValues(org uuid.UUID, desired []types.Value) error {

	existing, err := queries.ListValues(cp.authDB, org)
	if err != nil {
		return err
	}
	ids := map[string]uuid.UUID{}
	for _, v := range existing {
		ids[v.Name] = v.Id
	}

	declared := map[string]bool{}
	for _, v := range desired {
		declared[v.Name] = true
		if id, ok := ids[v.Name]; ok {
			err = queries.UpdateValue(cp.authDB, id, org, queries.UpdateValueParams{
				Name: v.Name, Selector: v.Selector, Data: v.Data, Priority: v.Priority,
			})
		} else {
			_, err = queries.CreateValue(cp.authDB, queries.CreateValueParams{
				OrganisationId: org, Name: v.Name, Selector: v.Selector, Data: v.Data, Priority: v.Priority,
			})
		}
		if err != nil {
			return fmt.Errorf("value %q: %w", v.Name, err)
		}
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteValue(cp.authDB, id, org); err != nil {
			return fmt.Errorf("deleting value %s: %w", id, err)
		}
	}
	return nil
}

func (cp *Controlplane) reconcileModules(org uuid.UUID, desired []types.Module) error {

	existing, err := queries.ListModules(cp.authDB, org)
	if err != nil {
		return err
	}
	ids := map[string]uuid.UUID{}
	for _, m := range existing {
		ids[m.Name] = m.Id
	}

	declared := map[string]bool{}
	for _, m := range desired {
		declared[m.Name] = true
		if id, ok := ids[m.Name]; ok {
			err = queries.UpdateModule(cp.authDB, id, org, queries.UpdateModuleParams{
				Name: m.Name, Document: m.Document, Parameters: m.Parameters,
			})
		} else {
			_, err = queries.CreateModule(cp.authDB, queries.CreateModuleParams{
				OrganisationId: org, Name: m.Name, Document: m.Document, Parameters: m.Parameters,
			})
		}
		if err != nil {
			return fmt.Errorf("module %q: %w", m.Name, err)
		}
	}

	for _, id := range reconcileDeletes(ids, declared) {
		if err := queries.DeleteModule(cp.authDB, id, org); err != nil {
			return fmt.Errorf("deleting module %s: %w", id, err)
		}
	}
	return nil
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

	sha, err := cp.syncGitSource(source)
	syncError := ""
	if err != nil {
		syncError = err.Error()
	}
	queries.UpdateGitSourceStatus(cp.authDB, organisationID, sha, syncError)

	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(fmt.Sprintf(`{"status":"success","sha":%q}`+"\n", sha)))
}
