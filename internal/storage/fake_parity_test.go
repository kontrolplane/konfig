package storage

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The bug that was fixed in SQL and stayed live here.
//
// A heartbeat carries no name and no organisation, so an upsert writing both
// unconditionally took every agent out of the organisation whose configuration
// it had just converged to. upsertAgentQuery COALESCEs them, and a postgres-only
// test pins that - while every heartbeat test in the repository runs against
// Fake, where the blanking was still happening. handleHeartbeat could have
// regressed and the suite would have stayed green.
func TestAHeartbeatDoesNotBlankWhatItDoesNotCarry(t *testing.T) {

	store := NewFake()
	ctx := context.Background()
	organisation := uuid.New()

	if err := store.CreateAgent(ctx, &types.Agent{
		Id:             "web-01",
		Name:           "web-01.example.com",
		OrganisationId: organisation,
		Status:         types.AgentStatusOnline,
		Facts:          map[string]string{"role": "web"},
	}); err != nil {
		t.Fatal(err)
	}

	// What a heartbeat actually sends: an id, a status, a timestamp, facts.
	if err := store.CreateAgent(ctx, &types.Agent{
		Id:       "web-01",
		Status:   types.AgentStatusOnline,
		LastSeen: time.Now(),
		Facts:    map[string]string{"role": "web"},
	}); err != nil {
		t.Fatal(err)
	}

	agent, err := store.GetAgent(ctx, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if agent.OrganisationId != organisation {
		t.Errorf("the heartbeat blanked the organisation: %v, want %v", agent.OrganisationId, organisation)
	}
	if agent.Name != "web-01.example.com" {
		t.Errorf("the heartbeat blanked the name: %q", agent.Name)
	}
}

// A genuine move between organisations still works, so the COALESCE above is a
// COALESCE and not a wall.
func TestANonEmptyValueStillWins(t *testing.T) {

	store := NewFake()
	ctx := context.Background()
	first, second := uuid.New(), uuid.New()

	_ = store.CreateAgent(ctx, &types.Agent{Id: "web-01", Name: "old", OrganisationId: first})
	_ = store.CreateAgent(ctx, &types.Agent{Id: "web-01", Name: "new", OrganisationId: second})

	agent, err := store.GetAgent(ctx, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if agent.OrganisationId != second || agent.Name != "new" {
		t.Errorf("a deliberate move was ignored: %q in %v", agent.Name, agent.OrganisationId)
	}
}

// The nil organisation matches nothing, as `WHERE organisation_id = $1` does
// against a NULL column. Equality returned every unassigned agent instead, so a
// scoping test could pass here while the same call leaked nothing in Postgres.
func TestTheNilOrganisationMatchesNoAgent(t *testing.T) {

	store := NewFake()
	ctx := context.Background()

	_ = store.CreateAgent(ctx, &types.Agent{Id: "unassigned"})
	_ = store.CreateAgent(ctx, &types.Agent{Id: "assigned", OrganisationId: uuid.New()})

	agents, err := store.ListAgentsByOrganisation(ctx, uuid.Nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(agents) != 0 {
		t.Errorf("the nil organisation matched %d agent(s)", len(agents))
	}
}

// Postgres round-trips through SQL, so a caller cannot reach a stored row by
// holding the struct it wrote, and two reads cannot alias each other. This type
// handed out the same pointer every time, which let a test pass by mutating its
// own fixture - and made "did the store actually write that?" unanswerable.
func TestAStoredAgentIsNotTheCallersStruct(t *testing.T) {

	store := NewFake()
	ctx := context.Background()

	written := &types.Agent{Id: "web-01", Name: "web-01", Facts: map[string]string{"role": "web"}}
	if err := store.CreateAgent(ctx, written); err != nil {
		t.Fatal(err)
	}

	written.Name = "mutated after the write"
	written.Facts["role"] = "mutated after the write"

	stored, err := store.GetAgent(ctx, "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if stored.Name != "web-01" {
		t.Errorf("mutating the caller's struct changed the store: %q", stored.Name)
	}
	if stored.Facts["role"] != "web" {
		t.Errorf("the fact map was shared with the caller: %q", stored.Facts["role"])
	}

	// And two reads are independent of each other.
	other, _ := store.GetAgent(ctx, "web-01")
	stored.Status = types.AgentStatusOffline
	if other.Status == types.AgentStatusOffline {
		t.Error("two reads returned the same pointer")
	}
}
