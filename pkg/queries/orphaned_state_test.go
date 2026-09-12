package queries

import (
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The orphan ledger records resources an agent was dispatched that the
// configuration no longer declares. It is a ledger rather than a derived view
// because a resource's disappearance is observable exactly once: the converge
// that computes it also overwrites the baseline it was computed from. Recorded
// when it happens, or lost.
//
// The two properties below are the ones that make the list worth reading:
// orphaned_at is a first sighting rather than a last sighting, and re-declaring a
// resource clears its entry. Get either wrong and the list becomes one operators
// learn to ignore, which is the same as not having it.

func orphan(id, kind string) types.OrphanedResource {
	return types.OrphanedResource{Id: id, Kind: kind}
}

// The first-sighting rule. RecordOrphans runs on every converge, so an entry is
// re-offered constantly; refreshing orphaned_at each time would make a resource
// undeclared for a month read as noticed on this sweep, and the age is the whole
// reason an operator acts on one entry before another.
func TestRecordOrphansKeepsTheFirstSighting(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_orphan_test")
	newAgent(t, db, "web-01", mine)

	if err := RecordOrphans(t.Context(), db, "web-01", []types.OrphanedResource{orphan("file.motd", "file")}); err != nil {
		t.Fatal(err)
	}

	first, err := ListOrphans(t.Context(), db, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 1 {
		t.Fatalf("listed %d orphans, want 1", len(first))
	}
	if first[0].Id != "file.motd" || first[0].Kind != "file" {
		t.Errorf("orphan = %+v, want the one that was recorded", first[0])
	}
	if first[0].OrphanedAt.IsZero() {
		t.Fatal("no first sighting was recorded: the list has no age to sort or act on")
	}

	time.Sleep(2 * time.Millisecond)
	if err := RecordOrphans(t.Context(), db, "web-01", []types.OrphanedResource{orphan("file.motd", "file")}); err != nil {
		t.Fatal(err)
	}

	again, err := ListOrphans(t.Context(), db, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != 1 {
		t.Fatalf("re-recording created a second entry: %+v", again)
	}
	if !again[0].OrphanedAt.Equal(first[0].OrphanedAt) {
		t.Errorf("orphaned_at moved from %v to %v: a month-old orphan would read as noticed on this sweep", first[0].OrphanedAt, again[0].OrphanedAt)
	}
}

// Re-declaring a resource clears its entry. The operator saying "I want it after
// all" has to remove it from the list, or the list fills with resolved entries
// and stops being read.
func TestClearOrphansRemovesRedeclaredResources(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_orphan_clear_test")
	newAgent(t, db, "web-01", mine)

	err := RecordOrphans(t.Context(), db, "web-01", []types.OrphanedResource{
		orphan("file.motd", "file"),
		orphan("package.nginx", "package"),
	})
	if err != nil {
		t.Fatal(err)
	}

	if err := ClearOrphans(t.Context(), db, "web-01", []string{"file.motd"}); err != nil {
		t.Fatal(err)
	}

	orphans, err := ListOrphans(t.Context(), db, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(orphans) != 1 || orphans[0].Id != "package.nginx" {
		t.Errorf("ledger = %+v, want only the resource still undeclared", orphans)
	}

	// Clearing something that was never there is the cheapest possible no-op, and
	// it is the common case: the caller passes the ids this converge added, which
	// is empty on every drift converge.
	if err := ClearOrphans(t.Context(), db, "web-01", []string{"never-orphaned"}); err != nil {
		t.Errorf("clearing an id that was never orphaned errored: %v", err)
	}
	if err := ClearOrphans(t.Context(), db, "web-01", nil); err != nil {
		t.Errorf("clearing nothing errored: %v", err)
	}
	if orphans, err = ListOrphans(t.Context(), db, "web-01"); err != nil {
		t.Fatal(err)
	}
	if len(orphans) != 1 {
		t.Errorf("a no-op clear changed the ledger: %+v", orphans)
	}
}

// Oldest first: the entry undeclared longest is the one most likely to be genuine
// rather than a config change still in flight, so it is the one to read first.
func TestListOrphansOrdersOldestFirst(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_orphan_order_test")
	newAgent(t, db, "web-01", mine)

	for _, id := range []string{"first", "second", "third"} {
		if err := RecordOrphans(t.Context(), db, "web-01", []types.OrphanedResource{orphan(id, "file")}); err != nil {
			t.Fatal(err)
		}
		// CURRENT_TIMESTAMP is per-statement, so without a gap the rows can share
		// an orphaned_at and the order falls back to the resource id.
		time.Sleep(2 * time.Millisecond)
	}

	orphans, err := ListOrphans(t.Context(), db, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(orphans) != 3 {
		t.Fatalf("listed %d orphans, want 3", len(orphans))
	}
	if orphans[0].Id != "first" || orphans[2].Id != "third" {
		t.Errorf("order = %s, %s, %s; want oldest first", orphans[0].Id, orphans[1].Id, orphans[2].Id)
	}
}

// The ledger is per agent, and an agent with nothing undeclared lists an empty
// slice rather than nil - which is what the console renders on the ordinary case
// where everything is as it should be.
func TestOrphanLedgersAreSeparatePerAgent(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_orphan_agent_test")
	newAgent(t, db, "web-01", mine)
	newAgent(t, db, "web-02", mine)
	newAgent(t, db, "theirs-01", theirs)

	empty, err := ListOrphans(t.Context(), db, "web-02")
	if err != nil {
		t.Fatal(err)
	}
	if empty == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null on the ordinary case where nothing is orphaned")
	}
	if len(empty) != 0 {
		t.Errorf("an agent with nothing undeclared has %d orphans", len(empty))
	}

	if err := RecordOrphans(t.Context(), db, "web-01", []types.OrphanedResource{orphan("file.motd", "file")}); err != nil {
		t.Fatal(err)
	}
	if err := RecordOrphans(t.Context(), db, "theirs-01", []types.OrphanedResource{orphan("file.motd", "file")}); err != nil {
		t.Fatal(err)
	}

	ours, err := ListOrphans(t.Context(), db, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(ours) != 1 {
		t.Errorf("listed %+v, want only this agent's entry", ours)
	}
	if empty, err = ListOrphans(t.Context(), db, "web-02"); err != nil {
		t.Fatal(err)
	}
	if len(empty) != 0 {
		t.Errorf("another agent's orphan appeared on this one: %+v", empty)
	}

	// The same resource id on two agents is the normal case - one config change
	// orphans it everywhere - so clearing it on one must not clear it on the other.
	if err := ClearOrphans(t.Context(), db, "web-01", []string{"file.motd"}); err != nil {
		t.Fatal(err)
	}
	still, err := ListOrphans(t.Context(), db, "theirs-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(still) != 1 {
		t.Error("clearing one agent's orphan cleared another agent's entry for the same resource")
	}
}

// Deregistering forgets the whole ledger, beside the dispatched state it was
// derived from. Since migration 0019 the database enforces that rather than the
// delete call: an orphan ledger for a host nobody can converge is an entry that
// can never be resolved and never goes away.
func TestOrphanLedgerGoesWithItsAgent(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_orphan_cascade_test")
	newAgent(t, db, "web-01", mine)

	if err := RecordOrphans(t.Context(), db, "web-01", []types.OrphanedResource{orphan("file.motd", "file")}); err != nil {
		t.Fatal(err)
	}

	if err := DeleteOrphans(t.Context(), db, "web-01"); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM orphaned_state WHERE agent_id = 'web-01'`); got != 0 {
		t.Errorf("%d entries survived the explicit delete", got)
	}

	if err := RecordOrphans(t.Context(), db, "web-01", []types.OrphanedResource{orphan("file.motd", "file")}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DELETE FROM agents WHERE id = 'web-01'`); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM orphaned_state WHERE agent_id = 'web-01'`); got != 0 {
		t.Errorf("%d entries outlived the agent they belong to", got)
	}

	if err := RecordOrphans(t.Context(), db, "never-registered", []types.OrphanedResource{orphan("file.motd", "file")}); err == nil {
		t.Error("an orphan was recorded for an agent that does not exist")
	}
}
