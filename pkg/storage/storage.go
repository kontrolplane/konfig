// Package storage persists agents and tasks for the controlplane.
// Storage is the interface; Memory and Postgres implement it.
package storage

import (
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
	CreateAgent(agent *types.Agent) error
	GetAgent(id string) (*types.Agent, error)
	DeleteAgent(id string) error
	UpdateAgentStatus(id string, status types.AgentStatus) error
	MarkStaleAgentsOffline(cutoff time.Time) error
	ListAgents() ([]*types.Agent, error)
	CreateTask(task *types.Task) error
	UpdateTask(task *types.Task) error
	GetTask(id string) (*types.Task, error)
	// Paged, newest first: limit/offset in, plus the total so a caller can say
	// "500 of 9,000" rather than truncating in silence.
	ListTasksByAgent(agentId string, limit, offset int) ([]*types.Task, int, error)
	ListTasksByJob(jobId string) ([]*types.Task, error)
	LatestStateTasks() ([]*types.Task, error)
	RecentStateTasks(agentId string, limit int) ([]*types.Task, error)
	FailStaleTasks(cutoff time.Time, reason string) (int, error)
	CreateJob(job *types.Job) error
	GetJob(id string) (*types.Job, error)
	// Paged, filtered and organisation-scoped in the query rather than after it:
	// filtering a page in Go returns short pages and a total that describes
	// something the caller cannot see.
	ListJobs(args ListJobsParams) ([]*types.Job, int, error)
	// JobSummaries counts returns and failures for many jobs in one query. The
	// list used to run a task query per job - 288 jobs a day means 8,601 queries
	// after a month - which is the whole reason job history was unsearchable.
	JobSummaries(jobIds []string) (map[string]JobSummary, error)
	SetDesiredState(agentId string, state types.DesiredState) error
	GetDesiredState(agentId string) (types.DesiredState, error)
}
