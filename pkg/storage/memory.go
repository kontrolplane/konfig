package storage

import (
	"fmt"
	"sort"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

var _ Storage = (*Memory)(nil)

type Memory struct {
	agents  map[string]*types.Agent
	tasks   map[string]*types.Task
	jobs    map[string]*types.Job
	desired map[string]types.DesiredState
	mu      sync.RWMutex
}

// NewMemory creates an empty in-memory storage, used for development and tests.
func NewMemory() *Memory {
	return &Memory{
		agents:  make(map[string]*types.Agent),
		tasks:   make(map[string]*types.Task),
		jobs:    make(map[string]*types.Job),
		desired: make(map[string]types.DesiredState),
	}
}

// CreateAgent stores the given agent, overwriting any agent with the same ID.
func (m *Memory) CreateAgent(agent *types.Agent) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.agents[agent.ID] = agent
	return nil
}

// GetAgent returns the agent with the given ID.
func (m *Memory) GetAgent(id string) (*types.Agent, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	agent, exists := m.agents[id]
	if !exists {
		return nil, fmt.Errorf("agent not found")
	}
	return agent, nil
}

// DeleteAgent removes the agent along with its desired state and task history.
func (m *Memory) DeleteAgent(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	delete(m.agents, id)
	delete(m.desired, id)
	for taskID, task := range m.tasks {
		if task.AgentID == id {
			delete(m.tasks, taskID)
		}
	}
	return nil
}

// UpdateAgentStatus sets the status of the agent with the given ID and refreshes its last seen time.
func (m *Memory) UpdateAgentStatus(id string, status types.AgentStatus) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if agent, exists := m.agents[id]; exists {
		agent.Status = status
		agent.LastSeen = time.Now()
		return nil
	}
	return fmt.Errorf("agent not found")
}

// MarkStaleAgentsOffline flips online agents to offline when their last heartbeat is older than the cutoff.
func (m *Memory) MarkStaleAgentsOffline(cutoff time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	for _, agent := range m.agents {
		if agent.Status == types.AgentStatusOnline && agent.LastSeen.Before(cutoff) {
			agent.Status = types.AgentStatusOffline
		}
	}
	return nil
}

// ListAgents returns all known agents.
func (m *Memory) ListAgents() ([]*types.Agent, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	agents := make([]*types.Agent, 0, len(m.agents))
	for _, agent := range m.agents {
		agents = append(agents, agent)
	}
	return agents, nil
}

// CreateTask stores the given task, overwriting any task with the same ID.
func (m *Memory) CreateTask(task *types.Task) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.tasks[task.ID] = task
	return nil
}

// UpdateTask replaces the stored task with the given one.
func (m *Memory) UpdateTask(task *types.Task) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.tasks[task.ID] = task
	return nil
}

// GetTask returns the task with the given ID.
func (m *Memory) GetTask(id string) (*types.Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	task, exists := m.tasks[id]
	if !exists {
		return nil, fmt.Errorf("task not found")
	}
	return task, nil
}

// ListTasksByAgent returns the tasks dispatched to the given agent, newest first.
func (m *Memory) ListTasksByAgent(agentID string) ([]*types.Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	tasks := make([]*types.Task, 0)
	for _, task := range m.tasks {
		if task.AgentID == agentID {
			tasks = append(tasks, task)
		}
	}

	sort.Slice(tasks, func(i, j int) bool { return tasks[i].CreatedAt.After(tasks[j].CreatedAt) })
	return tasks, nil
}

// ListTasksByJob returns the tasks belonging to the given job, newest first.
func (m *Memory) ListTasksByJob(jobID string) ([]*types.Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	tasks := make([]*types.Task, 0)
	for _, task := range m.tasks {
		if task.JobID == jobID {
			tasks = append(tasks, task)
		}
	}

	sort.Slice(tasks, func(i, j int) bool { return tasks[i].CreatedAt.After(tasks[j].CreatedAt) })
	return tasks, nil
}

// LatestStateTasks returns the most recent converge (state) task per agent.
func (m *Memory) LatestStateTasks() ([]*types.Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	latest := make(map[string]*types.Task)
	for _, task := range m.tasks {
		if task.TaskType != "state" {
			continue
		}
		if current, ok := latest[task.AgentID]; !ok || task.CreatedAt.After(current.CreatedAt) {
			latest[task.AgentID] = task
		}
	}

	tasks := make([]*types.Task, 0, len(latest))
	for _, task := range latest {
		tasks = append(tasks, task)
	}
	return tasks, nil
}

// CreateJob stores the given job.
func (m *Memory) CreateJob(job *types.Job) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.jobs[job.ID] = job
	return nil
}

// GetJob returns the job with the given ID.
func (m *Memory) GetJob(id string) (*types.Job, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	job, exists := m.jobs[id]
	if !exists {
		return nil, fmt.Errorf("job not found")
	}
	return job, nil
}

// ListJobs returns all jobs, newest first.
func (m *Memory) ListJobs() ([]*types.Job, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	jobs := make([]*types.Job, 0, len(m.jobs))
	for _, job := range m.jobs {
		jobs = append(jobs, job)
	}

	sort.Slice(jobs, func(i, j int) bool { return jobs[i].CreatedAt.After(jobs[j].CreatedAt) })
	return jobs, nil
}

// FailStaleTasks marks non-terminal (pending or running) tasks created before
// the cutoff as failed, returning how many were affected.
func (m *Memory) FailStaleTasks(cutoff time.Time, reason string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	failed := 0
	for _, task := range m.tasks {
		if (task.Status == types.TaskStatusRunning || task.Status == types.TaskStatusPending) && task.CreatedAt.Before(cutoff) {
			task.Status = types.TaskStatusFailed
			task.Error = reason
			failed++
		}
	}
	return failed, nil
}

// SetDesiredState replaces the desired resources for the given agent.
func (m *Memory) SetDesiredState(agentID string, state types.DesiredState) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.desired[agentID] = state
	return nil
}

// GetDesiredState returns the desired resources for the given agent; an agent
// without desired state yields an empty state.
func (m *Memory) GetDesiredState(agentID string) (types.DesiredState, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.desired[agentID], nil
}
