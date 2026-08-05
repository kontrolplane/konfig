package storage

import (
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
)

//go:embed schema.sql
var schemaSQL string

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

	// ponytail: schema is applied on startup via CREATE TABLE IF NOT EXISTS;
	// switch to a migration tool once there is a second migration.
	_, err = db.Exec(schemaSQL)
	if err != nil {
		return nil, fmt.Errorf("applying schema: %w", err)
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

	_, err = p.db.Exec(upsertAgentQuery, agent.ID, agent.Name, agent.Status, agent.LastSeen, facts, nullableUUID(agent.OrganisationID))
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
	var organisationID uuid.NullUUID

	err := row.Scan(
		&agent.ID,
		&agent.Name,
		&agent.Status,
		&agent.LastSeen,
		&facts,
		&organisationID,
	)
	if err != nil {
		return nil, err
	}

	err = json.Unmarshal(facts, &agent.Facts)
	if err != nil {
		return nil, err
	}

	if organisationID.Valid {
		agent.OrganisationID = organisationID.UUID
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
		task.ID,
		task.AgentID,
		task.JobID,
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

const listTasksByAgentQuery = `
SELECT id, agent_id, job_id, task_type, payload, status, result, error, created_at
FROM tasks WHERE agent_id = $1 ORDER BY created_at DESC`

// ListTasksByAgent returns the tasks dispatched to the given agent, newest first.
func (p *Postgres) ListTasksByAgent(agentID string) ([]*types.Task, error) {
	return p.queryTasks(listTasksByAgentQuery, agentID)
}

const listTasksByJobQuery = `
SELECT id, agent_id, job_id, task_type, payload, status, result, error, created_at
FROM tasks WHERE job_id = $1 ORDER BY created_at DESC`

// ListTasksByJob returns the tasks belonging to the given job, newest first.
func (p *Postgres) ListTasksByJob(jobID string) ([]*types.Task, error) {
	return p.queryTasks(listTasksByJobQuery, jobID)
}

const latestStateTasksQuery = `
SELECT DISTINCT ON (agent_id) id, agent_id, job_id, task_type, payload, status, result, error, created_at
FROM tasks WHERE task_type = 'state' ORDER BY agent_id, created_at DESC`

// LatestStateTasks returns the most recent converge (state) task per agent, so
// the dashboard can roll up fleet convergence health without one call per agent.
func (p *Postgres) LatestStateTasks() ([]*types.Task, error) {
	return p.queryTasks(latestStateTasksQuery)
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
		&task.ID,
		&task.AgentID,
		&task.JobID,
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

	_, err = p.db.Exec(insertJobQuery, job.ID, job.Function, args, job.Targets, job.CreatedAt)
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
SELECT id, function, args, targets, created_at FROM jobs ORDER BY created_at DESC`

// ListJobs returns all jobs, newest first.
func (p *Postgres) ListJobs() ([]*types.Job, error) {

	rows, err := p.db.Query(listJobsQuery)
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

	err := row.Scan(&job.ID, &job.Function, &args, &job.Targets, &job.CreatedAt)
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
func (p *Postgres) SetDesiredState(agentID string, state types.DesiredState) error {

	resources, err := json.Marshal(state)
	if err != nil {
		return err
	}

	_, err = p.db.Exec(setDesiredStateQuery, agentID, resources)
	return err
}

const getDesiredStateQuery = `
SELECT resources FROM desired_state WHERE agent_id = $1`

// GetDesiredState returns the desired resources for the given agent; an agent
// without desired state yields an empty state.
func (p *Postgres) GetDesiredState(agentID string) (types.DesiredState, error) {

	var resources []byte

	row := p.db.QueryRow(getDesiredStateQuery, agentID)
	err := row.Scan(&resources)
	if errors.Is(err, sql.ErrNoRows) {
		return types.DesiredState{}, nil
	}
	if err != nil {
		return types.DesiredState{}, err
	}

	var state types.DesiredState
	err = json.Unmarshal(resources, &state)
	if err != nil {
		return types.DesiredState{}, err
	}

	return state, nil
}
