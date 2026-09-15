package controlplane

import (
	"testing"
	"time"

	"github.com/kontrolplane/konfig/internal/testdb"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

const orphanTestAgent = "orphan-ledger-01"

func ledger(t *testing.T, cp *Controlplane) map[string]types.OrphanedResource {
	t.Helper()
	recorded, err := queries.ListOrphans(t.Context(), cp.authDB, orphanTestAgent)
	if err != nil {
		t.Fatalf("reading the ledger: %v", err)
	}
	byId := map[string]types.OrphanedResource{}
	for _, orphan := range recorded {
		byId[orphan.Id] = orphan
	}
	return byId
}

func ledgerController(t *testing.T) *Controlplane {
	t.Helper()
	db := testdb.Open(t)

	// orphaned_state references agents(id), so the host has to exist before the
	// ledger can record anything about it. Without this every RecordOrphans in
	// these tests was rejected by the constraint and the assertions read an empty
	// ledger - which is indistinguishable, from the test's side, from a ledger
	// that is not being written.
	testdb.Agents(t, db, orphanTestAgent)

	cp := &Controlplane{authDB: db}
	if err := queries.DeleteOrphans(t.Context(), db, orphanTestAgent); err != nil {
		t.Fatalf("clearing the ledger: %v", err)
	}
	return cp
}

// The whole point of the ledger: a resource dropped from the configuration is
// recorded once, at the converge that dropped it, because the baseline it was
// derived from is overwritten by that same converge and nothing can recompute it
// afterwards.
func TestTheLedgerRecordsWhatTheConfigurationDropped(t *testing.T) {

	cp := ledgerController(t)

	before := types.DesiredState{
		Files:    []types.File{{Name: "motd", Path: "/etc/motd"}, {Name: "issue", Path: "/etc/issue"}},
		Packages: []types.Package{{Name: "nginx"}},
	}
	after := types.DesiredState{
		Files: []types.File{{Name: "motd", Path: "/etc/motd"}},
	}

	cp.updateOrphanLedger(t.Context(), orphanTestAgent, before, after)

	recorded := ledger(t, cp)
	if len(recorded) != 2 {
		t.Fatalf("expected 2 ledger entries, got %d: %v", len(recorded), recorded)
	}
	if recorded["file.issue"].Kind != "file" {
		t.Errorf("file.issue recorded as kind %q", recorded["file.issue"].Kind)
	}
	if recorded["package.nginx"].Kind != "package" {
		t.Errorf("package.nginx recorded as kind %q", recorded["package.nginx"].Kind)
	}
	if recorded["file.issue"].OrphanedAt.IsZero() {
		t.Error("file.issue has no orphaned_at, so nothing can say how long it has been undeclared")
	}
}

// orphaned_at is a first sighting. Refreshing it on every converge would make a
// resource that has been undeclared for a month read as noticed on this sweep,
// and the age is the whole reason an operator acts on one entry before another.
//
// A later converge that still does not declare it. The drift sweep does
// this every five minutes for as long as the entry stands.
func TestTheLedgerKeepsTheFirstSighting(t *testing.T) {

	cp := ledgerController(t)

	before := types.DesiredState{Files: []types.File{{Name: "issue", Path: "/etc/issue"}}}
	cp.updateOrphanLedger(t.Context(), orphanTestAgent, before, types.DesiredState{})

	first := ledger(t, cp)["file.issue"].OrphanedAt
	if first.IsZero() {
		t.Fatal("nothing recorded")
	}

	time.Sleep(10 * time.Millisecond)
	cp.updateOrphanLedger(t.Context(), orphanTestAgent, before, types.DesiredState{})

	if again := ledger(t, cp)["file.issue"].OrphanedAt; !again.Equal(first) {
		t.Errorf("orphaned_at moved from %s to %s: the entry now reads as noticed today", first, again)
	}
}

// Declaring a resource again is the operator saying they want it after all. The
// entry has to go, or the list becomes one people learn to ignore.
//
// Put back: the previous dispatch was the empty state, this one declares
// it.
func TestTheLedgerForgetsARedeclaredResource(t *testing.T) {

	cp := ledgerController(t)

	declared := types.DesiredState{Files: []types.File{{Name: "issue", Path: "/etc/issue"}}}

	cp.updateOrphanLedger(t.Context(), orphanTestAgent, declared, types.DesiredState{})
	if len(ledger(t, cp)) != 1 {
		t.Fatal("the removal was not recorded")
	}

	cp.updateOrphanLedger(t.Context(), orphanTestAgent, types.DesiredState{}, declared)

	if recorded := ledger(t, cp); len(recorded) != 0 {
		t.Errorf("the ledger still holds %v after the resource was declared again", recorded)
	}
}

// A converge that changed nothing must not touch the ledger at all. This is the
// case every drift sweep in the fleet takes, so it is the one that decides
// whether the ledger is affordable in the dispatch path.
//
// Seed an entry, then converge with an identical state either side.
func TestAnUnchangedConvergeLeavesTheLedgerAlone(t *testing.T) {

	cp := ledgerController(t)

	unchanged := types.DesiredState{Files: []types.File{{Name: "motd", Path: "/etc/motd"}}}

	cp.updateOrphanLedger(t.Context(), orphanTestAgent, types.DesiredState{Files: []types.File{{Name: "gone", Path: "/etc/gone"}}}, unchanged)
	cp.updateOrphanLedger(t.Context(), orphanTestAgent, unchanged, unchanged)

	if recorded := ledger(t, cp); len(recorded) != 1 || recorded["file.gone"].Id != "file.gone" {
		t.Errorf("an unchanged converge changed the ledger: %v", recorded)
	}
}
