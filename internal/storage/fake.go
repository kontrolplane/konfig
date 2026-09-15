package storage

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

var _ Storage = (*Fake)(nil)

// Fake is an in-memory Storage, for tests.
//
// It used to be a deployment mode: a controlplane started with no DATABASE_URL
// ran on it, and that configuration only half worked. Agents, tasks and jobs
// lived here, while profiles, values, teams, audit and everything else went
// through pkg/queries against a database that did not exist - so authentication
// was off, the git source could not sync, and no configuration could be
// rendered. It was not a smaller konfig; it was a konfig that could not converge
// anything, and it existed mainly because the tests needed a store.
//
// So it is what it always was, named honestly. main() requires DATABASE_URL now,
// and TestFakeIsNotReachableFromProduction keeps this out of the binary.
//
// Its behaviour is not free-form: the parity tests in recent_state_tasks_test.go
// run the same suite against this and against Postgres, because a fake that
// answers differently from the real store is worse than no fake at all.
//
// Every method takes the context the interface takes and every one of them
// ignores it: a map read under a mutex has nothing to cancel. It is in the
// signature so a caller cannot tell the two implementations apart, which is the
// only way the parity above means anything.
type Fake struct {
	agents  map[string]*types.Agent
	tasks   map[string]*types.Task
	jobs    map[string]*types.Job
	desired map[string]types.DesiredState
	mu      sync.RWMutex
}

// NewFake creates an empty in-memory store. Tests only; see the guard in
// fake_reachability_test.go.
func NewFake() *Fake {
	return &Fake{
		agents:  make(map[string]*types.Agent),
		tasks:   make(map[string]*types.Task),
		jobs:    make(map[string]*types.Job),
		desired: make(map[string]types.DesiredState),
	}
}

// CreateAgent stores the given agent, mirroring the upsert Postgres performs.
//
// An update must not blank what the caller did not send. The SQL says so at
// length (upsertAgentQuery): a heartbeat carries no name and no organisation,
// so writing EXCLUDED over both took every agent out of the organisation whose
// configuration it had just converged to. That was fixed in SQL and pinned by a
// postgres-only test - while every heartbeat test in the repository runs on this
// type, where the bug was still live. A fake that answers differently from the
// thing it stands in for is not a test double, it is a second implementation
// with no tests.
func (m *Fake) CreateAgent(_ context.Context, agent *types.Agent) error {

	m.mu.Lock()
	defer m.mu.Unlock()

	stored := cloneAgent(agent)

	if existing, present := m.agents[agent.Id]; present {
		if stored.Name == "" {
			stored.Name = existing.Name
		}
		if stored.OrganisationId == uuid.Nil {
			stored.OrganisationId = existing.OrganisationId
		}
		// Not in the upsert's column list, so the row keeps it.
		stored.ConvergedSha = existing.ConvergedSha
	}

	m.agents[agent.Id] = stored
	return nil
}

// cloneAgent copies an agent on the way in and on the way out.
//
// Postgres round-trips through SQL, so a caller cannot reach a stored row by
// holding the struct it wrote and a second read cannot alias the first. This
// type handed out the same pointer every time, which let a test pass by mutating
// its own fixture - and made a whole class of "did the store actually write
// that?" question unanswerable here.
func cloneAgent(agent *types.Agent) *types.Agent {

	if agent == nil {
		return nil
	}

	copied := *agent
	if agent.Facts != nil {
		copied.Facts = make(map[string]string, len(agent.Facts))
		for key, value := range agent.Facts {
			copied.Facts[key] = value
		}
	}
	return &copied
}

// GetAgent returns the agent with the given ID.
func (m *Fake) GetAgent(_ context.Context, id string) (*types.Agent, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	agent, exists := m.agents[id]
	if !exists {
		return nil, fmt.Errorf("agent not found")
	}
	return cloneAgent(agent), nil
}

// DeleteAgent removes the agent along with its desired state and task history.
func (m *Fake) DeleteAgent(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	delete(m.agents, id)
	delete(m.desired, id)
	for taskId, task := range m.tasks {
		if task.AgentId == id {
			delete(m.tasks, taskId)
		}
	}
	return nil
}

// UpdateAgentStatus sets the status of the agent with the given ID and refreshes its last seen time.
func (m *Fake) UpdateAgentStatus(_ context.Context, id string, status types.AgentStatus) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if agent, exists := m.agents[id]; exists {
		agent.Status = status
		agent.LastSeen = time.Now()
		return nil
	}
	return fmt.Errorf("agent not found")
}

// RecordConvergedSha stores the commit an agent's last successful converge was rendered from.
func (m *Fake) RecordConvergedSha(_ context.Context, id, sha string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if agent, exists := m.agents[id]; exists {
		agent.ConvergedSha = sha
		return nil
	}
	return fmt.Errorf("agent not found")
}

// MarkStaleAgentsOffline flips online agents to offline when their last heartbeat is older than the cutoff.
func (m *Fake) MarkStaleAgentsOffline(_ context.Context, cutoff time.Time) error {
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
func (m *Fake) ListAgents(_ context.Context) ([]*types.Agent, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	agents := make([]*types.Agent, 0, len(m.agents))
	for _, agent := range m.agents {
		agents = append(agents, cloneAgent(agent))
	}
	return agents, nil
}

// ListAgentsByOrganisation returns one organisation's agents.
func (m *Fake) ListAgentsByOrganisation(_ context.Context, organisationId uuid.UUID) ([]*types.Agent, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	// The nil organisation matches nothing, as `WHERE organisation_id = $1`
	// does against a NULL column. Matching on equality instead returned every
	// unassigned agent in the store - so a scoping test could pass here while
	// the same call leaked nothing in Postgres, and the reverse.
	if organisationId == uuid.Nil {
		return []*types.Agent{}, nil
	}

	agents := make([]*types.Agent, 0, len(m.agents))
	for _, agent := range m.agents {
		if agent.OrganisationId == organisationId {
			agents = append(agents, cloneAgent(agent))
		}
	}
	return agents, nil
}

// CreateTask stores the given task, overwriting any task with the same ID.
func (m *Fake) CreateTask(_ context.Context, task *types.Task) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.tasks[task.Id] = task
	return nil
}

// UpdateTask replaces the stored task with the given one.
func (m *Fake) UpdateTask(_ context.Context, task *types.Task) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.tasks[task.Id] = task
	return nil
}

// GetTask returns the task with the given ID.
func (m *Fake) GetTask(_ context.Context, id string) (*types.Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	task, exists := m.tasks[id]
	if !exists {
		return nil, fmt.Errorf("task not found")
	}
	return task, nil
}

// ListTasksByAgent returns the tasks dispatched to the given agent, newest
// first, at most MaxTasksByAgent of them (the same bound postgres applies).
func (m *Fake) ListTasksByAgent(_ context.Context, agentId string, limit, offset int) ([]*types.Task, int, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	tasks := make([]*types.Task, 0)
	for _, task := range m.tasks {
		if task.AgentId == agentId {
			tasks = append(tasks, task)
		}
	}

	sort.Slice(tasks, func(i, j int) bool { return tasks[i].CreatedAt.After(tasks[j].CreatedAt) })
	return paginate(tasks, limit, offset, MaxTasksByAgent)
}

// paginate applies the same bounds the postgres LIMIT/OFFSET clauses do, and
// returns the total behind the page, so the two storages cannot disagree about
// what a page is. The parity test runs one fixture through both.
func paginate[T any](items []T, limit, offset, max int) ([]T, int, error) {

	total := len(items)
	if limit <= 0 || limit > max {
		limit = max
	}
	if offset < 0 {
		offset = 0
	}
	if offset >= total {
		return []T{}, total, nil
	}

	end := offset + limit
	if end > total {
		end = total
	}
	return items[offset:end], total, nil
}

// truncate keeps at most limit items, so the fake applies the same bounds
// as the postgres LIMIT clauses rather than quietly returning more.
func truncate[T any](items []T, limit int) []T {
	if limit > 0 && len(items) > limit {
		return items[:limit]
	}
	return items
}

// ListTasksByJob returns the tasks belonging to the given job, newest first.
func (m *Fake) ListTasksByJob(_ context.Context, jobId string) ([]*types.Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	tasks := make([]*types.Task, 0)
	for _, task := range m.tasks {
		if task.JobId == jobId {
			tasks = append(tasks, task)
		}
	}

	sort.Slice(tasks, func(i, j int) bool { return tasks[i].CreatedAt.After(tasks[j].CreatedAt) })
	return tasks, nil
}

// LatestStateTasks returns the most recent converge (state) task per agent,
// ordered by agent id, skipping agents that no longer exist (postgres reaches
// tasks through the agents table).
func (m *Fake) LatestStateTasks(_ context.Context) ([]*types.Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	latest := make(map[string]*types.Task)
	for _, task := range m.tasks {
		if task.TaskType != "state" {
			continue
		}
		if _, known := m.agents[task.AgentId]; !known {
			continue
		}
		if current, ok := latest[task.AgentId]; !ok || task.CreatedAt.After(current.CreatedAt) {
			latest[task.AgentId] = task
		}
	}

	agentIds := make([]string, 0, len(latest))
	for id := range latest {
		agentIds = append(agentIds, id)
	}
	sort.Strings(agentIds)

	tasks := make([]*types.Task, 0, len(latest))
	for _, id := range agentIds {
		tasks = append(tasks, latest[id])
	}
	return tasks, nil
}

// RecentStateTasks returns the most recent applied converge (state) tasks per
// agent, newest first within each agent and at most limit per agent, skipping
// dry runs. An empty agentId covers every known agent. Grouped by agent and
// ordered by agent id to match the postgres lateral join, including its
// restriction to agents that still exist.
func (m *Fake) RecentStateTasks(_ context.Context, agentId string, limit int) ([]*types.Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if limit <= 0 {
		return []*types.Task{}, nil
	}

	byAgent := make(map[string][]*types.Task)
	for _, task := range m.tasks {
		if task.TaskType != "state" {
			continue
		}
		if agentId != "" && task.AgentId != agentId {
			continue
		}
		if _, known := m.agents[task.AgentId]; !known {
			continue
		}
		if test, _ := task.Payload["test"].(bool); test {
			continue
		}
		byAgent[task.AgentId] = append(byAgent[task.AgentId], task)
	}

	agentIds := make([]string, 0, len(byAgent))
	for id := range byAgent {
		agentIds = append(agentIds, id)
	}
	sort.Strings(agentIds)

	tasks := make([]*types.Task, 0)
	for _, id := range agentIds {
		group := byAgent[id]
		sort.Slice(group, func(i, j int) bool { return group[i].CreatedAt.After(group[j].CreatedAt) })
		tasks = append(tasks, truncate(group, limit)...)
	}
	return tasks, nil
}

// CreateJob stores the given job.
func (m *Fake) CreateJob(_ context.Context, job *types.Job) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.jobs[job.Id] = job
	return nil
}

// GetJob returns the job with the given ID.
func (m *Fake) GetJob(_ context.Context, id string) (*types.Job, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	job, exists := m.jobs[id]
	if !exists {
		return nil, fmt.Errorf("job not found")
	}
	return job, nil
}

// ListJobs returns the newest jobs first, at most MaxJobs of them (the same
// bound postgres applies).
//
// The same filtering the SQL does, in the same order, so the parity test
// can run one fixture through both and compare.
func (m *Fake) ListJobs(_ context.Context, args ListJobsParams) ([]*types.Job, int, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	failedJobs := map[string]bool{}
	if args.FailedOnly {
		for _, task := range m.tasks {
			if task.Status == types.TaskStatusFailed && task.JobId != "" {
				failedJobs[task.JobId] = true
			}
		}
	}

	jobs := make([]*types.Job, 0, len(m.jobs))
	for _, job := range m.jobs {
		if args.OrganisationId != uuid.Nil && job.OrganisationId != args.OrganisationId {
			continue
		}
		if args.Trigger != "" && !strings.HasPrefix(job.Trigger, args.Trigger) {
			continue
		}
		if args.FailedOnly && !failedJobs[job.Id] {
			continue
		}
		jobs = append(jobs, job)
	}

	sort.Slice(jobs, func(i, j int) bool { return jobs[i].CreatedAt.After(jobs[j].CreatedAt) })
	return paginate(jobs, args.Limit, args.Offset, MaxJobs)
}

// JobSummaries rolls up the tasks of many jobs at once, mirroring the postgres
// aggregate.
func (m *Fake) JobSummaries(_ context.Context, jobIds []string) (map[string]JobSummary, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	wanted := map[string]bool{}
	for _, id := range jobIds {
		wanted[id] = true
	}

	summaries := map[string]JobSummary{}
	for _, task := range m.tasks {
		if task.JobId == "" || !wanted[task.JobId] {
			continue
		}
		summary := summaries[task.JobId]
		if task.Status == types.TaskStatusCompleted || task.Status == types.TaskStatusFailed {
			summary.Returned++
		}
		if task.Status == types.TaskStatusFailed {
			summary.Failed++
		}
		summaries[task.JobId] = summary
	}
	return summaries, nil
}

// FailStaleTasks marks non-terminal (pending or running) tasks created before
// the cutoff as failed, returning how many were affected.
func (m *Fake) FailStaleTasks(_ context.Context, cutoff time.Time, reason string) (int, error) {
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

// CountOpenTasks counts how many of the given tasks are still pending or
// running.
func (m *Fake) CountOpenTasks(_ context.Context, taskIds []string) (int, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	open := 0
	for _, id := range taskIds {
		task, ok := m.tasks[id]
		if !ok {
			continue
		}
		if task.Status == types.TaskStatusRunning || task.Status == types.TaskStatusPending {
			open++
		}
	}
	return open, nil
}

// SetDesiredState replaces the desired resources for the given agent.
func (m *Fake) SetDesiredState(_ context.Context, agentId string, state types.DesiredState) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.desired[agentId] = state
	return nil
}

// GetDesiredState returns the desired resources for the given agent; an agent
// without desired state yields an empty state.
func (m *Fake) GetDesiredState(_ context.Context, agentId string) (types.DesiredState, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.desired[agentId], nil
}
