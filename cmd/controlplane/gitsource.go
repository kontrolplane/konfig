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
// returns the synced commit sha. ponytail: additive — files removed from the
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

	log.Printf("git sync for org %s: %d files at %s", source.OrganisationId, len(uploads), sha[:min(7, len(sha))])
	return sha, nil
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
