// Package storage persists agents and tasks for the controlplane.
// Storage is the interface; Memory and Postgres implement it.
package storage

import (
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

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
	ListTasksByAgent(agentId string) ([]*types.Task, error)
	ListTasksByJob(jobId string) ([]*types.Task, error)
	LatestStateTasks() ([]*types.Task, error)
	RecentStateTasks(agentId string, limit int) ([]*types.Task, error)
	FailStaleTasks(cutoff time.Time, reason string) (int, error)
	CreateJob(job *types.Job) error
	GetJob(id string) (*types.Job, error)
	ListJobs() ([]*types.Job, error)
	SetDesiredState(agentId string, state types.DesiredState) error
	GetDesiredState(agentId string) (types.DesiredState, error)
}
