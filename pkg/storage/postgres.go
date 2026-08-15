package storage

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
)

var _ Storage = (*Postgres)(nil)

type Postgres struct {
	db *sql.DB
}

// NewPostgres connects to the postgres database at the given URL and applies the schema.
func NewPostgres(url string) (*Postgres, error) {

	db, err := sql.Open("pgx", url)
	if err != nil {
		return nil, err
	}

	err = db.Ping()
	if err != nil {
		return nil, err
	}

	if err := Migrate(db); err != nil {
		return nil, err
	}

	return &Postgres{db: db}, nil
}

// Close closes the underlying database connection pool.
func (p *Postgres) Close() error {
	return p.db.Close()
}

// DB returns the underlying *sql.DB so the auth queries and handlers can share
// the same connection pool.
func (p *Postgres) DB() *sql.DB {
	return p.db
}

const upsertAgentQuery = `
INSERT INTO agents (
	id,
	name,
	status,
	last_seen,
	facts,
	organisation_id
) VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (id) DO UPDATE SET
	name = EXCLUDED.name,
	status = EXCLUDED.status,
	last_seen = EXCLUDED.last_seen,
	facts = EXCLUDED.facts,
	organisation_id = EXCLUDED.organisation_id`

// CreateAgent stores the given agent, overwriting any agent with the same ID.
func (p *Postgres) CreateAgent(agent *types.Agent) error {

	facts, err := json.Marshal(agent.Facts)
	if err != nil {
		return err
	}

	_, err = p.db.Exec(upsertAgentQuery, agent.Id, agent.Name, agent.Status, agent.LastSeen, facts, nullableUUID(agent.OrganisationId))
	return err
}

// nullableUUID returns nil for the zero UUID so it stores as SQL NULL.
func nullableUUID(id uuid.UUID) interface{} {

	if id == uuid.Nil {
		return nil
	}

	return id
}

const getAgentQuery = `
SELECT id, name, status, last_seen, facts, organisation_id FROM agents WHERE id = $1`

// GetAgent returns the agent with the given ID.
func (p *Postgres) GetAgent(id string) (*types.Agent, error) {

	row := p.db.QueryRow(getAgentQuery, id)

	agent, err := scanAgent(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("agent not found")
	}
	return agent, err
}

// DeleteAgent removes the agent along with its desired state and task history.
func (p *Postgres) DeleteAgent(id string) error {

	transaction, err := p.db.Begin()
	if err != nil {
		return err
	}
	defer transaction.Rollback()

	statements := []string{
		`DELETE FROM tasks WHERE agent_id = $1`,
		`DELETE FROM desired_state WHERE agent_id = $1`,
		`DELETE FROM agents WHERE id = $1`,
	}
	for _, statement := range statements {
		_, err = transaction.Exec(statement, id)
		if err != nil {
			return err
		}
	}

	return transaction.Commit()
}

const updateAgentStatusQuery = `
UPDATE agents SET status = $2, last_seen = $3 WHERE id = $1`

// UpdateAgentStatus sets the status of the agent with the given ID and refreshes its last seen time.
func (p *Postgres) UpdateAgentStatus(id string, status types.AgentStatus) error {

	result, err := p.db.Exec(updateAgentStatusQuery, id, status, time.Now())
	if err != nil {
		return err
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("agent not found")
	}

	return nil
}

const markStaleAgentsOfflineQuery = `
UPDATE agents SET status = $1 WHERE status = $2 AND last_seen < $3`

// MarkStaleAgentsOffline flips online agents to offline when their last heartbeat is older than the cutoff.
func (p *Postgres) MarkStaleAgentsOffline(cutoff time.Time) error {

	_, err := p.db.Exec(markStaleAgentsOfflineQuery, types.AgentStatusOffline, types.AgentStatusOnline, cutoff)
	return err
}

const listAgentsQuery = `
SELECT id, name, status, last_seen, facts, organisation_id FROM agents`

// ListAgents returns all known agents.
func (p *Postgres) ListAgents() ([]*types.Agent, error) {

	rows, err := p.db.Query(listAgentsQuery)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	agents := make([]*types.Agent, 0)
	for rows.Next() {
		agent, err := scanAgent(rows)
		if err != nil {
			return nil, err
		}
		agents = append(agents, agent)
	}

	return agents, rows.Err()
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanAgent(row rowScanner) (*types.Agent, error) {

	agent := &types.Agent{}
	var facts []byte
	var organisationId uuid.NullUUID

	err := row.Scan(
		&agent.Id,
		&agent.Name,
		&agent.Status,
		&agent.LastSeen,
		&facts,
		&organisationId,
	)
	if err != nil {
		return nil, err
	}

	err = json.Unmarshal(facts, &agent.Facts)
	if err != nil {
		return nil, err
	}

	if organisationId.Valid {
		agent.OrganisationId = organisationId.UUID
	}

	return agent, nil
}

const upsertTaskQuery = `
INSERT INTO tasks (
	id,
	agent_id,
	job_id,
	task_type,
	payload,
	status,
	result,
	error,
	created_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
ON CONFLICT (id) DO UPDATE SET
	status = EXCLUDED.status,
	result = EXCLUDED.result,
	error = EXCLUDED.error`

// CreateTask stores the given task, overwriting any task with the same ID.
func (p *Postgres) CreateTask(task *types.Task) error {
	return p.saveTask(task)
}

// UpdateTask replaces the stored task with the given one.
func (p *Postgres) UpdateTask(task *types.Task) error {
	return p.saveTask(task)
}

func (p *Postgres) saveTask(task *types.Task) error {

	payload, err := json.Marshal(task.Payload)
	if err != nil {
		return err
	}

	_, err = p.db.Exec(upsertTaskQuery,
		task.Id,
		task.AgentId,
		task.JobId,
		task.TaskType,
		payload,
		task.Status,
		task.Result,
		task.Error,
		task.CreatedAt,
	)
	return err
}

const getTaskQuery = `
SELECT id, agent_id, job_id, task_type, payload, status, result, error, created_at FROM tasks WHERE id = $1`

// GetTask returns the task with the given ID.
func (p *Postgres) GetTask(id string) (*types.Task, error) {

	row := p.db.QueryRow(getTaskQuery, id)

	task, err := scanTask(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("task not found")
	}
	return task, err
}

// MaxTasksByAgent caps ListTasksByAgent. Task history is append-only and never
// bounded by anything but RETENTION_DAYS (which defaults to keep-everything), so
// an agent that has been converging every five minutes for a month holds ~9,000
// rows, each carrying its full result text. The read is a "what happened here"
// history view: the newest page of it answers the question, and the cap keeps a
// single request from materialising megabytes.
const MaxTasksByAgent = 500

// MaxJobs caps ListJobs, for the same reason: a fleet on a 5-minute schedule
// creates 288 jobs a day, and the endpoint had no LIMIT at all.
const MaxJobs = 500

const listTasksByAgentQuery = `
SELECT id, agent_id, job_id, task_type, payload, status, result, error, created_at
FROM tasks WHERE agent_id = $1 ORDER BY created_at DESC LIMIT $2`

// ListTasksByAgent returns the tasks dispatched to the given agent, newest
// first, at most MaxTasksByAgent of them.
func (p *Postgres) ListTasksByAgent(agentId string) ([]*types.Task, error) {
	return p.queryTasks(listTasksByAgentQuery, agentId, MaxTasksByAgent)
}

const listTasksByJobQuery = `
SELECT id, agent_id, job_id, task_type, payload, status, result, error, created_at
FROM tasks WHERE job_id = $1 ORDER BY created_at DESC`

// ListTasksByJob returns the tasks belonging to the given job, newest first.
func (p *Postgres) ListTasksByJob(jobId string) ([]*types.Task, error) {
	return p.queryTasks(listTasksByJobQuery, jobId)
}

// latestStateTasksQuery is the same lateral shape as recentStateTasksQuery below,
// with a window of one. DISTINCT ON (agent_id) reads correctly but has to walk
// every state task in the table before it can dedupe them - measured at ~100ms
// over 400k rows, on a dashboard read - whereas the lateral does one indexed
// lookup per agent and stops at the first row.
const latestStateTasksQuery = `
SELECT latest.id, latest.agent_id, latest.job_id, latest.task_type, latest.payload, latest.status, latest.result, latest.error, latest.created_at
FROM agents
JOIN LATERAL (
	SELECT id, agent_id, job_id, task_type, payload, status, result, error, created_at
	FROM tasks
	WHERE tasks.agent_id = agents.id
		AND tasks.task_type = 'state'
	ORDER BY tasks.created_at DESC
	LIMIT 1
) AS latest ON true
ORDER BY latest.agent_id`

// LatestStateTasks returns the most recent converge (state) task per agent, so
// the dashboard can roll up fleet convergence health without one call per agent.
// Includes dry runs: this is "the last thing this agent was asked to converge".
func (p *Postgres) LatestStateTasks() ([]*types.Task, error) {
	return p.queryTasks(latestStateTasksQuery)
}

// recentStateTasksQuery reads the newest applied converges per agent in one
// round trip. The lateral join is the point: for each agent row it does a single
// index lookup on (task_type, agent_id, created_at DESC) and stops after `limit`
// rows, so the cost is bounded by fleet size times limit rather than by the
// whole task history. The alternative shapes both scan: DISTINCT ON returns only
// one row per agent (too few - the newest converge may be a dry run or a no-op),
// and a window function has to read every state task before it can rank them.
const recentStateTasksQuery = `
SELECT recent.id, recent.agent_id, recent.job_id, recent.task_type, recent.payload, recent.status, recent.result, recent.error, recent.created_at
FROM agents
JOIN LATERAL (
	SELECT id, agent_id, job_id, task_type, payload, status, result, error, created_at
	FROM tasks
	WHERE tasks.agent_id = agents.id
		AND tasks.task_type = 'state'
		AND tasks.payload->>'test' IS DISTINCT FROM 'true'
	ORDER BY tasks.created_at DESC
	LIMIT $1
) AS recent ON true
ORDER BY recent.agent_id, recent.created_at DESC`

const recentStateTasksByAgentQuery = `
SELECT id, agent_id, job_id, task_type, payload, status, result, error, created_at
FROM tasks
WHERE agent_id = $2
	AND task_type = 'state'
	AND payload->>'test' IS DISTINCT FROM 'true'
	-- One primary-key lookup, so the deleted-agent case matches the fleet query
	-- above (which only sees tasks reachable from an agents row).
	AND EXISTS (SELECT 1 FROM agents WHERE agents.id = $2)
ORDER BY created_at DESC
LIMIT $1`

// RecentStateTasks returns the most recent applied converge (state) tasks per
// agent, newest first within each agent and at most limit per agent, skipping
// dry runs (`konfig test`, which carry test = true in their payload). An empty
// agentId covers every known agent in one query; otherwise it is scoped to that
// agent. Tasks whose agent has since been deleted are not returned.
//
// This is the bounded replacement for "read an agent's entire task history to
// find one row". The caller still picks the row it wants out of the returned
// window - only it knows the converge report grammar - which is why this returns
// a window rather than a single task: the newest applied converge can still be a
// reconnect fast-path no-op that reports no per-resource lines.
func (p *Postgres) RecentStateTasks(agentId string, limit int) ([]*types.Task, error) {

	if limit <= 0 {
		return []*types.Task{}, nil
	}

	if agentId != "" {
		return p.queryTasks(recentStateTasksByAgentQuery, limit, agentId)
	}

	return p.queryTasks(recentStateTasksQuery, limit)
}

func (p *Postgres) queryTasks(query string, args ...any) ([]*types.Task, error) {

	rows, err := p.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	tasks := make([]*types.Task, 0)
	for rows.Next() {
		task, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		tasks = append(tasks, task)
	}

	return tasks, rows.Err()
}

func scanTask(row rowScanner) (*types.Task, error) {

	task := &types.Task{}
	var payload []byte

	err := row.Scan(
		&task.Id,
		&task.AgentId,
		&task.JobId,
		&task.TaskType,
		&payload,
		&task.Status,
		&task.Result,
		&task.Error,
		&task.CreatedAt,
	)
	if err != nil {
		return nil, err
	}

	err = json.Unmarshal(payload, &task.Payload)
	if err != nil {
		return nil, err
	}

	return task, nil
}

const failStaleTasksQuery = `
UPDATE tasks
SET status = $1, error = $2
WHERE status IN ($3, $4) AND created_at < $5`

// FailStaleTasks marks non-terminal (pending or running) tasks created before
// the cutoff as failed, returning how many were affected.
func (p *Postgres) FailStaleTasks(cutoff time.Time, reason string) (int, error) {

	result, err := p.db.Exec(failStaleTasksQuery, types.TaskStatusFailed, reason, types.TaskStatusPending, types.TaskStatusRunning, cutoff)
	if err != nil {
		return 0, err
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return 0, err
	}

	return int(affected), nil
}

const insertJobQuery = `
INSERT INTO jobs (id, function, args, targets, created_at) VALUES ($1, $2, $3, $4, $5)`

// CreateJob stores the given job.
func (p *Postgres) CreateJob(job *types.Job) error {

	args, err := json.Marshal(job.Args)
	if err != nil {
		return err
	}

	_, err = p.db.Exec(insertJobQuery, job.Id, job.Function, args, job.Targets, job.CreatedAt)
	return err
}

const getJobQuery = `
SELECT id, function, args, targets, created_at FROM jobs WHERE id = $1`

// GetJob returns the job with the given ID.
func (p *Postgres) GetJob(id string) (*types.Job, error) {

	job, err := scanJob(p.db.QueryRow(getJobQuery, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("job not found")
	}
	return job, err
}

const listJobsQuery = `
SELECT id, function, args, targets, created_at FROM jobs ORDER BY created_at DESC LIMIT $1`

// ListJobs returns the newest jobs first, at most MaxJobs of them. The caller
// builds a report per job, so an unbounded list is also an unbounded number of
// follow-up task queries.
func (p *Postgres) ListJobs() ([]*types.Job, error) {

	rows, err := p.db.Query(listJobsQuery, MaxJobs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	jobs := make([]*types.Job, 0)
	for rows.Next() {
		job, err := scanJob(rows)
		if err != nil {
			return nil, err
		}
		jobs = append(jobs, job)
	}

	return jobs, rows.Err()
}

func scanJob(row rowScanner) (*types.Job, error) {

	job := &types.Job{}
	var args []byte

	err := row.Scan(&job.Id, &job.Function, &args, &job.Targets, &job.CreatedAt)
	if err != nil {
		return nil, err
	}

	err = json.Unmarshal(args, &job.Args)
	if err != nil {
		return nil, err
	}

	return job, nil
}

const setDesiredStateQuery = `
INSERT INTO desired_state (
	agent_id,
	resources
) VALUES ($1, $2)
ON CONFLICT (agent_id) DO UPDATE SET
	resources = EXCLUDED.resources`

// SetDesiredState replaces the desired resources for the given agent.
func (p *Postgres) SetDesiredState(agentId string, state types.DesiredState) error {

	resources, err := json.Marshal(state)
	if err != nil {
		return err
	}

	_, err = p.db.Exec(setDesiredStateQuery, agentId, resources)
	return err
}

const getDesiredStateQuery = `
SELECT resources FROM desired_state WHERE agent_id = $1`

// GetDesiredState returns the desired resources for the given agent; an agent
// without desired state yields an empty state.
func (p *Postgres) GetDesiredState(agentId string) (types.DesiredState, error) {

	var resources []byte

	row := p.db.QueryRow(getDesiredStateQuery, agentId)
	err := row.Scan(&resources)
	if errors.Is(err, sql.ErrNoRows) {
		return types.DesiredState{}, nil
	}
	if err != nil {
		return types.DesiredState{}, err
	}

	var state types.DesiredState
	// Rows written before the JSON tags were renamed still carry the old keys.
	err = types.UnmarshalStoredState(resources, &state)
	if err != nil {
		return types.DesiredState{}, err
	}

	return state, nil
}
