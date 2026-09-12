// Package storage persists the controlplane's fleet state: agents, the tasks
// dispatched to them, and the jobs those tasks belong to.
//
// It is not the only thing that talks to the database, and the boundary is
// deliberate rather than historical. Everything an organisation *declares* -
// profiles, values, modules, reactors, orchestrations, schedules, teams, users,
// audit - is reconciled from git and read through pkg/queries as plain functions
// over a context and a *sql.DB. What lives here is the state konfig *observes*: it changes on
// every heartbeat and every dispatch, it is what a test has to drive to exercise
// a converge, and it is the only part worth being able to fake.
//
// So this is an interface with two implementations and pkg/queries is not. A
// second interface over the declared config would buy a fake nobody needs -
// those tests want a real database precisely because the SQL is the thing under
// test - and cost the ability to write a query without adding a method to two
// implementations first.
//
// Postgres is what ships. Fake is for tests, and a test keeps it that way; see
// fake.go.
package storage

import (
	"context"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// ListJobsParams filters a job listing.
type ListJobsParams struct {
	OrganisationId uuid.UUID
	// Trigger matches what caused the fan-out ("schedule nightly_converge").
	// A prefix, so "schedule" finds every schedule's runs.
	Trigger string
	// FailedOnly keeps jobs where at least one agent failed, which is the
	// question an operator actually asks of history.
	FailedOnly bool
	Limit      int
	Offset     int
}

// JobSummary is one job's roll-up: how many of its tasks returned and how many
// failed.
type JobSummary struct {
	Returned int
	Failed   int
}

type Storage interface {
	CreateAgent(ctx context.Context, agent *types.Agent) error
	GetAgent(ctx context.Context, id string) (*types.Agent, error)
	DeleteAgent(ctx context.Context, id string) error
	UpdateAgentStatus(ctx context.Context, id string, status types.AgentStatus) error
	RecordConvergedSha(ctx context.Context, id, sha string) error
	MarkStaleAgentsOffline(ctx context.Context, cutoff time.Time) error
	ListAgents(ctx context.Context) ([]*types.Agent, error)
	// ListAgentsByOrganisation is ListAgents scoped in the query.
	//
	// Nearly every caller wants one organisation's agents and was filtering the
	// whole deployment's in Go - including every fleet fan-out, which means the
	// entire multi-tenant agent table, with every host's facts blob, read and
	// discarded on each converge sweep. Scoping in SQL also lets the index added
	// in 0017 do its job.
	ListAgentsByOrganisation(ctx context.Context, organisationId uuid.UUID) ([]*types.Agent, error)
	CreateTask(ctx context.Context, task *types.Task) error
	UpdateTask(ctx context.Context, task *types.Task) error
	GetTask(ctx context.Context, id string) (*types.Task, error)
	// Paged, newest first: limit/offset in, plus the total so a caller can say
	// "500 of 9,000" rather than truncating in silence.
	ListTasksByAgent(ctx context.Context, agentId string, limit, offset int) ([]*types.Task, int, error)
	ListTasksByJob(ctx context.Context, jobId string) ([]*types.Task, error)
	LatestStateTasks(ctx context.Context) ([]*types.Task, error)
	RecentStateTasks(ctx context.Context, agentId string, limit int) ([]*types.Task, error)
	FailStaleTasks(ctx context.Context, cutoff time.Time, reason string) (int, error)
	// CountOpenTasks counts how many of the given tasks have not reached a
	// terminal status. One query for a whole wave: the batched rollout polls
	// this every 500ms, and asking per task meant a 25% wave over a thousand
	// agents issued up to sixty thousand single-row reads to answer one
	// yes-or-no question.
	CountOpenTasks(ctx context.Context, taskIds []string) (int, error)
	CreateJob(ctx context.Context, job *types.Job) error
	GetJob(ctx context.Context, id string) (*types.Job, error)
	// Paged, filtered and organisation-scoped in the query rather than after it:
	// filtering a page in Go returns short pages and a total that describes
	// something the caller cannot see.
	ListJobs(ctx context.Context, args ListJobsParams) ([]*types.Job, int, error)
	// JobSummaries counts returns and failures for many jobs in one query. The
	// list used to run a task query per job - 288 jobs a day means 8,601 queries
	// after a month - which is the whole reason job history was unsearchable.
	JobSummaries(ctx context.Context, jobIds []string) (map[string]JobSummary, error)
	SetDesiredState(ctx context.Context, agentId string, state types.DesiredState) error
	GetDesiredState(ctx context.Context, agentId string) (types.DesiredState, error)
}
