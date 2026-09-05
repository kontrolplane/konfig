package gitsync

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
)

// TestGatherFiles checks what a repository's files/ directory yields. Nested
// files keep a slash-separated path relative to files/.
func TestGatherFiles(t *testing.T) {

	dir := t.TempDir()
	filesDir := filepath.Join(dir, "files")
	if err := os.MkdirAll(filepath.Join(filesDir, "nginx"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(filesDir, "motd"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(filesDir, "nginx", "nginx.conf"), []byte("worker_processes 1;"), 0o644); err != nil {
		t.Fatal(err)
	}

	uploads, err := GatherFiles(filesDir)
	if err != nil {
		t.Fatalf("gatherFiles failed: %v", err)
	}
	if len(uploads) != 2 {
		t.Fatalf("got %d uploads, want 2", len(uploads))
	}

	byName := map[string]string{}
	for _, upload := range uploads {
		byName[upload.Name] = string(upload.Content)
		sum := sha256.Sum256(upload.Content)
		if upload.Hash != hex.EncodeToString(sum[:]) {
			t.Errorf("bad hash for %q", upload.Name)
		}
	}

	if byName["motd"] != "hello\n" || byName["nginx/nginx.conf"] != "worker_processes 1;" {
		t.Fatalf("unexpected uploads: %+v", byName)
	}
}

func TestGatherFilesNoDir(t *testing.T) {
	uploads, err := GatherFiles(filepath.Join(t.TempDir(), "files"))
	if err != nil {
		t.Fatalf("expected nil error for missing dir, got %v", err)
	}
	if len(uploads) != 0 {
		t.Fatalf("expected no uploads, got %d", len(uploads))
	}
}

// TestReconcileDeletes checks that a reconcile removes exactly what the manifest
// stopped declaring: one of two names deletes only that one, everything declared
// deletes nothing, and an empty or absent manifest deletes all of them.
func TestReconcileDeletes(t *testing.T) {

	web := uuid.New()
	db := uuid.New()
	existing := map[string]uuid.UUID{"web": web, "db": db}

	deletes := reconcileDeletes(existing, map[string]bool{"web": true})
	if len(deletes) != 1 || deletes[0] != db {
		t.Fatalf("expected only db (%s) deleted, got %v", db, deletes)
	}

	if got := reconcileDeletes(existing, map[string]bool{"web": true, "db": true}); len(got) != 0 {
		t.Fatalf("expected no deletes, got %v", got)
	}

	if got := reconcileDeletes(existing, map[string]bool{}); len(got) != 2 {
		t.Fatalf("expected both deleted, got %v", got)
	}
}

// TestReconcileCountsRecord checks the per-kind tallies a sync reports, across
// an object the manifest declares and the database lacks and one that exists
// but differs.
func TestReconcileCountsRecord(t *testing.T) {

	counts := reconcileCounts{}
	if counts.changed() {
		t.Error("a pass that wrote nothing must not report a change")
	}

	counts.record(true)
	counts.record(false)
	counts.record(false)
	counts.Deleted++

	if counts.Created != 1 || counts.Updated != 2 || counts.Deleted != 1 {
		t.Errorf("counts = %+v, want 1 created, 2 updated, 1 deleted", counts)
	}
	if !counts.changed() {
		t.Error("a pass that wrote must report a change")
	}
}

// The sync tally names only the kinds that moved: a sync that touched one profile
// must not report six kinds of zero.
func TestSyncCountsOnlyKeepsChangedKinds(t *testing.T) {

	counts := syncCounts{}
	counts.add("values", reconcileCounts{})
	if counts.changed() || len(counts) != 0 {
		t.Fatalf("an unchanged kind must be left out, got %+v", counts)
	}

	counts.add("profiles", reconcileCounts{Updated: 1})
	if !counts.changed() {
		t.Error("a changed kind must make the sync changed")
	}
	if _, ok := counts["values"]; ok {
		t.Error("values did not change and must be absent")
	}
	if counts["profiles"].Updated != 1 {
		t.Errorf("counts = %+v, want profiles updated 1", counts)
	}
}

func TestSyncEventName(t *testing.T) {

	if got := syncEventName(nil); got != "synced" {
		t.Errorf("syncEventName(nil) = %q, want synced", got)
	}
	if got := syncEventName(errors.New("git clone: boom")); got != "sync_failed" {
		t.Errorf("syncEventName(err) = %q, want sync_failed", got)
	}
}

// The payload must carry what a reactor rule or an operator matches on (the
// commit, the branch, what moved, the error) and nothing an operator would be
// unhappy to see broadcast: the repo URL is the one git source field that can
// carry an embedded credential.
func TestSyncEventData(t *testing.T) {

	source := types.GitSource{
		OrganisationId: uuid.New(),
		Repo:           "https://konfig:ghs_secrettoken@github.com/acme/fleet.git",
		Branch:         "main",
	}
	counts := syncCounts{}
	counts.add("profiles", reconcileCounts{Created: 2, Deleted: 1})

	data := syncEventData(source, "a1b2c3d4", counts, nil)

	if data["sha"] != "a1b2c3d4" || data["branch"] != "main" || data["changed"] != true {
		t.Errorf("data = %+v, want the sha, branch and changed", data)
	}
	if got := data["counts"].(syncCounts)["profiles"]; got.Created != 2 || got.Deleted != 1 {
		t.Errorf("counts = %+v, want 2 created and 1 deleted", got)
	}
	if _, ok := data["error"]; ok {
		t.Error("a successful sync must carry no error")
	}
	if rendered := fmt.Sprint(data); strings.Contains(rendered, "ghs_secrettoken") || strings.Contains(rendered, "github.com") {
		t.Errorf("the repo url must stay out of the payload: %s", rendered)
	}
}

// TestSyncEventDataFailure checks what a failed sync still reports. A sync that
// pruned two files and then failed reports both: the operator needs to know the
// org was left half-reconciled.
func TestSyncEventDataFailure(t *testing.T) {

	source := types.GitSource{OrganisationId: uuid.New(), Branch: "release"}

	counts := syncCounts{}
	counts.add("files", reconcileCounts{Deleted: 2})

	data := syncEventData(source, "", counts, errors.New(`storing "motd": db is down`))

	if data["error"] != `storing "motd": db is down` {
		t.Errorf("data = %+v, want the sync error", data)
	}
	if data["sha"] != "" || data["changed"] != true {
		t.Errorf("data = %+v, want an empty sha and changed true", data)
	}
}

// End to end over a real bus: a sync that changed something lands on
// events.<org>.config.synced, and a no-op poll (which every org does every couple
// of minutes) publishes nothing at all.
//
//	KONFIG_TEST_NATS_URL=nats://localhost:4222 go test ./internal/controlplane/gitsync -run TestEmitSyncEvent -v
func TestEmitSyncEventPublishes(t *testing.T) {

	url := os.Getenv("KONFIG_TEST_NATS_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_NATS_URL to run")
	}
	bus, err := messagebus.NewMessageBus(url)
	if err != nil {
		t.Fatalf("connecting to nats: %v", err)
	}
	defer bus.Close()

	source := types.GitSource{OrganisationId: uuid.New(), Repo: "https://github.com/acme/fleet.git", Branch: "main"}

	received := make(chan *types.Event, 4)
	unsubscribe, err := bus.SubscribeEvents("events."+source.OrganisationId.String()+".>", func(event *types.Event) {
		received <- event
	})
	if err != nil {
		t.Fatalf("subscribing: %v", err)
	}
	defer unsubscribe()

	sy, _ := testSyncer(nil)
	sy.fleet = &fakeFleet{bus: bus}

	changed := syncCounts{}
	changed.add("profiles", reconcileCounts{Updated: 1})
	sy.emitSyncEvent(source, "a1b2c3d4", changed, nil)
	sy.emitSyncEvent(source, "a1b2c3d4", syncCounts{}, nil)

	select {
	case event := <-received:
		if event.Category != "config" || event.Name != "synced" {
			t.Errorf("got %s.%s, want config.synced", event.Category, event.Name)
		}
		if event.AgentId != "" {
			t.Errorf("a sync is org-scoped, want no agent, got %q", event.AgentId)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no config.synced event arrived")
	}

	select {
	case event := <-received:
		t.Errorf("a no-op sync must publish nothing, got %s.%s", event.Category, event.Name)
	case <-time.After(300 * time.Millisecond):
	}
}
