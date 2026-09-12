package gitsync

import (
	"context"
	"database/sql"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/controlplane/audit"
	"github.com/kontrolplane/konfig/internal/controlplane/githubapp"
	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// fakeFleet records what a sync handed back, which is the whole point of the
// interface: these are the four things reconciling a repository is allowed to
// cause, and a test can assert on each without a controlplane behind it.
//
// bus, when set, forwards EmitEvent to a real message bus, so the one test that
// wants an end-to-end publish keeps it.
type fakeFleet struct {
	bus *messagebus.MessageBus

	mu         sync.Mutex
	converged  []uuid.UUID
	events     []fakeEvent
	invalidate int
	observed   []error
}

type fakeEvent struct {
	category string
	name     string
	agentId  string
	org      uuid.UUID
	data     map[string]interface{}
}

func (f *fakeFleet) ConvergeOrganisation(_ context.Context, organisationId uuid.UUID) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.converged = append(f.converged, organisationId)
}

func (f *fakeFleet) EmitEvent(category, name, agentId string, organisationId uuid.UUID, data map[string]interface{}) {
	f.mu.Lock()
	f.events = append(f.events, fakeEvent{category, name, agentId, organisationId, data})
	f.mu.Unlock()

	if f.bus == nil {
		return
	}
	f.bus.PublishEvent(&types.Event{
		Id:        uuid.New().String(),
		OrgId:     organisationId.String(),
		Category:  category,
		Name:      name,
		AgentId:   agentId,
		Data:      data,
		Timestamp: time.Now(),
	})
}

func (f *fakeFleet) InvalidateConfigCache() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.invalidate++
}

func (f *fakeFleet) ObserveSync(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.observed = append(f.observed, err)
}

// testSyncer builds a Syncer over db with a recording fleet, which is what the
// database-backed tests below drive.
func testSyncer(db *sql.DB) (*Syncer, *fakeFleet) {
	fleet := &fakeFleet{}
	return New(context.Background(), db, variables.ServerServiceConfiguration{}, githubapp.New("", ""), audit.NewRecorder(db), fleet, true), fleet
}
