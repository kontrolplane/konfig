package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

var _ Storage = (*Postgres)(nil)

// Pool defaults. One *sql.DB backs the whole controlplane - this package,
// pkg/queries, the render sweep, gitsync and the auth handlers all draw from it
// - and database/sql's own defaults are the wrong shape for a fan-out at both
// ends.
//
// Unlimited open connections is not a lack of a limit, it is a limit set by
// Postgres instead: a thousand-agent converge lands heartbeats, acks and results
// concurrently, and the pool opens connections until the server answers "sorry,
// too many clients already" - which fails the heartbeats that decide whether a
// live agent is marked offline. Stock postgres allows 100, so the cap belongs
// here and it belongs below that number, divided by however many controlplanes
// share the database. DATABASE_MAX_CONNS is the knob for that.
//
// Two idle connections is the same mistake pointed the other way. Every burst
// past two opened a connection, ran one query and closed it, paying a TCP
// handshake plus startup plus authentication per query at exactly the moment the
// fleet is busiest. Idle matches open so a burst reuses rather than churns, and
// ConnMaxIdleTime hands the connections back when the fleet goes quiet.
const (
	defaultMaxConns     = 25
	connMaxLifetime     = 30 * time.Minute
	connMaxIdleTime     = 5 * time.Minute
	maxConnsEnvironment = "DATABASE_MAX_CONNS"
)

// Session defaults applied to every pooled connection.
//
// Every query now carries a context, so a caller that goes away - a client that
// hangs up, a background loop the shutdown cancelled - takes its query with it.
// These remain the bound on the case no context covers: a query nobody
// abandoned that simply never finishes. Without them a runaway plan runs until
// Postgres or the operating system stops it, holding a pool connection the whole
// time. A slow query and a small pool is the pair that turns one bad plan into a
// fleet-wide outage, so the two are fixed together.
//
// They are defaults rather than overrides - a DSN that names any of them is left
// alone, because an operator who set one has a reason.
var sessionDefaults = map[string]string{
	// Long enough for the heaviest legitimate listing, short enough that a
	// sequential scan on a grown table surfaces as an error someone reads
	// rather than as a connection that never comes back.
	"statement_timeout": "15000",
	// A converge write blocked behind a retention sweep should fail and be
	// retried, not queue.
	"lock_timeout": "5000",
	// A transaction left open by a panic between Begin and Commit otherwise
	// holds its locks and its xmin horizon until the process dies.
	"idle_in_transaction_session_timeout": "30000",
}

type Postgres struct {
	db *sql.DB
}

// NewPostgres connects to the postgres database at the given URL and applies the schema.
func NewPostgres(url string) (*Postgres, error) {

	config, err := pgx.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parsing the database url: %w", err)
	}

	if config.RuntimeParams == nil {
		config.RuntimeParams = map[string]string{}
	}
	for parameter, value := range sessionDefaults {
		if _, set := config.RuntimeParams[parameter]; !set {
			config.RuntimeParams[parameter] = value
		}
	}

	db := stdlib.OpenDB(*config)

	maxConns := poolSize()
	db.SetMaxOpenConns(maxConns)
	db.SetMaxIdleConns(maxConns)
	db.SetConnMaxLifetime(connMaxLifetime)
	db.SetConnMaxIdleTime(connMaxIdleTime)

	err = db.Ping()
	if err != nil {
		db.Close()
		return nil, err
	}

	if err := Migrate(db); err != nil {
		db.Close()
		return nil, err
	}

	slog.Info("database connected",
		slog.Int("max_connections", maxConns),
		slog.String("statement_timeout", config.RuntimeParams["statement_timeout"]))

	return &Postgres{db: db}, nil
}

// poolSize reads DATABASE_MAX_CONNS, falling back to a default that suits a
// single controlplane against a stock postgres.
//
// The floor is two rather than one, and that is not a style choice: the
// migration runner holds a session-level advisory lock on one connection and
// migrates on it, and reads the applied versions through the pool. A pool that
// can only ever hand out one connection makes that run wait on itself forever.
func poolSize() int {
	configured := os.Getenv(maxConnsEnvironment)
	if configured == "" {
		return defaultMaxConns
	}

	size, err := strconv.Atoi(configured)
	if err != nil || size < 2 {
		slog.Warn("ignoring an unusable "+maxConnsEnvironment,
			slog.String("value", configured),
			slog.Int("using", defaultMaxConns))
		return defaultMaxConns
	}

	return size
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
	-- COALESCE on the two columns a heartbeat is not required to carry, for the
	-- same reason upsertTaskQuery below COALESCEs report and state_hash: an
	-- update must not blank what the caller did not send.
	--
	-- handleHeartbeat builds a fresh types.Agent on every full beat, and
	-- neither name nor organisation is guaranteed - authorizeAgent answers
	-- uuid.Nil whenever the presented token does not resolve to an
	-- organisation, and nullableUUID turns that into SQL NULL. So a fleet
	-- whose organisation token was rotated, still beating with the old one,
	-- had every host's organisation_id set to NULL: ListAgentsByOrganisation
	-- stopped returning them, so they vanished from their tenant's console
	-- while still beating, and render.Ordered gates profile matching on a
	-- non-nil organisation, so the very next converge rendered no profile
	-- layers at all and the host silently stopped enforcing everything the
	-- organisation had declared.
	--
	-- A non-NULL value still wins, so a genuine move between organisations
	-- works exactly as before; only "I was told nothing" is preserved.
	--
	-- facts is deliberately left as EXCLUDED.facts. It has the same shape of
	-- risk, but the two callers that reach this both send facts, and
	-- preserving a stale fact map is not obviously safer than clearing it -
	-- stale facts mis-target a selector, where absent facts fail one. That is
	-- a judgement for whoever owns targeting, not a silent change here.
	name = COALESCE(NULLIF(EXCLUDED.name, ''), agents.name),
	status = EXCLUDED.status,
	last_seen = EXCLUDED.last_seen,
	facts = EXCLUDED.facts,
	organisation_id = COALESCE(EXCLUDED.organisation_id, agents.organisation_id)`

// CreateAgent stores the given agent, overwriting any agent with the same ID.
func (p *Postgres) CreateAgent(ctx context.Context, agent *types.Agent) error {

	facts, err := json.Marshal(agent.Facts)
	if err != nil {
		return err
	}

	_, err = p.db.ExecContext(ctx, upsertAgentQuery, agent.Id, agent.Name, agent.Status, agent.LastSeen, facts, nullableUUID(agent.OrganisationId))
	return err
}

// nullableUUID returns nil for the zero UUID so it stores as SQL NULL.
func nullableUUID(id uuid.UUID) interface{} {

	if id == uuid.Nil {
		return nil
	}

	return id
}

// RecordConvergedSha stores the commit an agent's last successful converge was
// rendered from. Only ever called with the sha the task itself carried, so the
// answer describes the converge that proved it rather than whatever the
// organisation has synced by now.
func (p *Postgres) RecordConvergedSha(ctx context.Context, id, sha string) error {
	_, err := p.db.ExecContext(ctx, `UPDATE agents SET converged_sha = $2 WHERE id = $1`, id, sha)
	return err
}

const getAgentQuery = `
SELECT id, name, status, last_seen, facts, organisation_id, converged_sha FROM agents WHERE id = $1`

// GetAgent returns the agent with the given ID.
func (p *Postgres) GetAgent(ctx context.Context, id string) (*types.Agent, error) {

	row := p.db.QueryRowContext(ctx, getAgentQuery, id)

	agent, err := scanAgent(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("agent not found")
	}
	return agent, err
}

// DeleteAgent removes the agent along with its desired state and task history.
func (p *Postgres) DeleteAgent(ctx context.Context, id string) error {

	transaction, err := p.db.BeginTx(ctx, nil)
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
		_, err = transaction.ExecContext(ctx, statement, id)
		if err != nil {
			return err
		}
	}

	return transaction.Commit()
}

const updateAgentStatusQuery = `
UPDATE agents SET status = $2, last_seen = $3 WHERE id = $1`

// UpdateAgentStatus sets the status of the agent with the given ID and refreshes its last seen time.
func (p *Postgres) UpdateAgentStatus(ctx context.Context, id string, status types.AgentStatus) error {

	result, err := p.db.ExecContext(ctx, updateAgentStatusQuery, id, status, time.Now())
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
func (p *Postgres) MarkStaleAgentsOffline(ctx context.Context, cutoff time.Time) error {

	_, err := p.db.ExecContext(ctx, markStaleAgentsOfflineQuery, types.AgentStatusOffline, types.AgentStatusOnline, cutoff)
	return err
}

const listAgentsQuery = `
SELECT id, name, status, last_seen, facts, organisation_id, converged_sha FROM agents`

const listAgentsByOrganisationQuery = listAgentsQuery + ` WHERE organisation_id = $1`

// ListAgents returns all known agents.
func (p *Postgres) ListAgents(ctx context.Context) ([]*types.Agent, error) {

	rows, err := p.db.QueryContext(ctx, listAgentsQuery)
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

// ListAgentsByOrganisation returns one organisation's agents.
func (p *Postgres) ListAgentsByOrganisation(ctx context.Context, organisationId uuid.UUID) ([]*types.Agent, error) {

	rows, err := p.db.QueryContext(ctx, listAgentsByOrganisationQuery, organisationId)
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
		&agent.ConvergedSha,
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

// The payload/state split 0020 introduced, and the result/report overlap 0021
// settled, expressed once for every read below.
//
// A read reassembles the payload the caller wrote: the inline flags, plus the
// state fetched back through its hash. Doing that in SQL rather than in Go is
// what keeps the change inside this file - scanTask, the Task type, and every
// consumer above them still see one payload with a state in it.
//
// result is derived the same way: the report's prose when the task carries a
// report, the stored column when it does not. That is what keeps a command's
// output intact through a change that only meant to stop duplicating a
// converge's - a command produces output and no report, so the column is the
// only place its return value lives.
const taskPayloadExpression = `CASE WHEN ts.state IS NULL THEN t.payload
		ELSE t.payload || jsonb_build_object('state', ts.state) END`

const taskResultExpression = `COALESCE(NULLIF(t.report->>'text', ''), t.result)`

const taskStateJoin = `LEFT JOIN task_states ts ON ts.hash = t.state_hash`

// The read column list every task query shares, in the order scanTask expects.
// LEFT rather than an inner join throughout: a command task references no state,
// and an inner join would silently drop every one of them from these reads.
const taskColumns = `t.id, t.agent_id, t.job_id, t.task_type,
	` + taskPayloadExpression + ` AS payload,
	t.status, ` + taskResultExpression + ` AS result, t.error, t.report, t.created_at`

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
	report,
	created_at,
	state_hash
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, ` + taskStateHashExpression + `)
ON CONFLICT (id) DO UPDATE SET
	status = EXCLUDED.status,
	result = EXCLUDED.result,
	error = EXCLUDED.error,
	-- A dispatch writes no report and a result writes one, so an update must not
	-- blank what the agent sent: keep the existing report when the incoming row
	-- carries none.
	report = COALESCE(EXCLUDED.report, tasks.report),
	-- Same reasoning for the state: only the dispatch carries one, so a result
	-- coming back must not drop the reference the dispatch stored.
	state_hash = COALESCE(EXCLUDED.state_hash, tasks.state_hash)`

// The content address, computed by Postgres over its own canonical rendering of
// the value so that this and the 0020 backfill agree on a hash for the same
// document. NULL in, NULL out: a task with no state references none.
const taskStateHashExpression = `
	CASE WHEN $11::jsonb IS NULL THEN NULL
	     ELSE encode(sha256(convert_to($11::jsonb::text, 'UTF8')), 'hex') END`

const upsertTaskStateQuery = `
INSERT INTO task_states (hash, state)
VALUES (encode(sha256(convert_to($1::jsonb::text, 'UTF8')), 'hex'), $1::jsonb)
ON CONFLICT (hash) DO NOTHING`

// CreateTask stores the given task, overwriting any task with the same ID.
func (p *Postgres) CreateTask(ctx context.Context, task *types.Task) error {
	return p.saveTask(ctx, task)
}

// UpdateTask replaces the stored task with the given one.
func (p *Postgres) UpdateTask(ctx context.Context, task *types.Task) error {
	return p.saveTask(ctx, task)
}

// splitTaskState separates a task's desired state from the rest of its payload.
//
// The state is the whole weight of a converge dispatch and is identical across
// every converge dispatching the same configuration, so it is stored once and
// referenced. What is left - the source_sha, fast and test flags - stays inline,
// because those are what the dashboard's lateral joins filter on, and pushing
// them behind a join would make the fleet-wide converge read pay for the
// deduplication.
//
// The hash is not computed here. Go renders JSON as {"a":1} and Postgres renders
// jsonb as {"a": 1}, so a hash taken on this side would never equal one taken by
// the 0020 backfill on the same document, and the two would store the same state
// twice forever. Both sides therefore hash the value Postgres itself canonicalises,
// which is the only form they can agree on.
//
// A task with no state - a command, a legacy row - returns nil, so "nothing to
// look up" is a NULL reference rather than a hash of nothing.
func splitTaskState(payload map[string]interface{}) (rest []byte, state []byte, err error) {

	value, ok := payload["state"]
	if !ok || value == nil {
		rest, err = json.Marshal(payload)
		return rest, nil, err
	}

	state, err = json.Marshal(value)
	if err != nil {
		return nil, nil, err
	}

	without := make(map[string]interface{}, len(payload))
	for key, item := range payload {
		if key == "state" {
			continue
		}
		without[key] = item
	}
	rest, err = json.Marshal(without)
	return rest, state, err
}

func (p *Postgres) saveTask(ctx context.Context, task *types.Task) error {

	payload, state, err := splitTaskState(task.Payload)
	if err != nil {
		return err
	}

	// Two statements, in one transaction.
	//
	// The state is written first because the task's foreign key requires it to
	// exist, and separately because ON CONFLICT DO NOTHING makes the common case
	// - the hundredth converge of an unchanged configuration - touch no rows at
	// all rather than rewrite the same document.
	//
	// The transaction is what closes the gap between them. Nothing references a
	// freshly inserted state until the task lands, which is exactly the condition
	// the retention sweep's anti-join deletes on: a sweep landing between these
	// two statements removed the row the second one is about to point at, and the
	// insert then failed on tasks_state_hash_fkey. A microsecond window against an
	// hourly sweep is rare rather than theoretical, and the two writes were always
	// one fact.
	transaction, err := p.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer transaction.Rollback()

	if state != nil {
		if _, err := transaction.ExecContext(ctx, upsertTaskStateQuery, state); err != nil {
			return err
		}
	}

	_, err = transaction.ExecContext(ctx, upsertTaskQuery,
		task.Id,
		task.AgentId,
		task.JobId,
		task.TaskType,
		payload,
		task.Status,
		task.Result,
		task.Error,
		nullableJSON(task.Report),
		task.CreatedAt,
		nullableJSON(state),
	)
	if err != nil {
		return err
	}

	return transaction.Commit()
}

const getTaskQuery = `
SELECT ` + taskColumns + ` FROM tasks t ` + taskStateJoin + ` WHERE t.id = $1`

// GetTask returns the task with the given ID.
func (p *Postgres) GetTask(ctx context.Context, id string) (*types.Task, error) {

	row := p.db.QueryRowContext(ctx, getTaskQuery, id)

	task, err := scanTask(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("task not found")
	}
	return task, err
}

// MaxTasksByAgent is the default and largest page of ListTasksByAgent. Task
// history is append-only and never bounded by anything but RETENTION_DAYS (which
// defaults to keep-everything), so an agent converging every five minutes for a
// month holds ~9,000 rows, each carrying its full result text: one request must
// not materialise all of it.
//
// The cap alone was a silent truncation - "here are 500 rows" reads identically
// to "here are all 47 rows" - so both reads take a limit and an offset and
// return the total alongside the page, and the caller says which it got.
const MaxTasksByAgent = 500

// MaxJobs is the same for ListJobs: a fleet on a 5-minute schedule creates 288
// jobs a day, and the endpoint had no LIMIT at all before the cap.
const MaxJobs = 500

// page clamps a requested limit/offset to something a single query should serve.
func page(limit, offset, max int) (int, int) {
	if limit <= 0 || limit > max {
		limit = max
	}
	if offset < 0 {
		offset = 0
	}
	return limit, offset
}

const listTasksByAgentQuery = `
SELECT ` + taskColumns + `
FROM tasks t ` + taskStateJoin + `
WHERE t.agent_id = $1 ORDER BY t.created_at DESC LIMIT $2 OFFSET $3`

const countTasksByAgentQuery = `SELECT count(*) FROM tasks WHERE agent_id = $1`

// ListTasksByAgent returns one page of the tasks dispatched to the given agent,
// newest first, with the total behind it. Both reads use the composite index
// 0008 added, which carries the sort as well as the filter.
func (p *Postgres) ListTasksByAgent(ctx context.Context, agentId string, limit, offset int) ([]*types.Task, int, error) {

	limit, offset = page(limit, offset, MaxTasksByAgent)

	tasks, err := p.queryTasks(ctx, listTasksByAgentQuery, agentId, limit, offset)
	if err != nil {
		return nil, 0, err
	}

	var total int
	if err := p.db.QueryRowContext(ctx, countTasksByAgentQuery, agentId).Scan(&total); err != nil {
		return nil, 0, err
	}
	return tasks, total, nil
}

const listTasksByJobQuery = `
SELECT ` + taskColumns + `
FROM tasks t ` + taskStateJoin + `
WHERE t.job_id = $1 ORDER BY t.created_at DESC`

// ListTasksByJob returns the tasks belonging to the given job, newest first.
func (p *Postgres) ListTasksByJob(ctx context.Context, jobId string) ([]*types.Task, error) {
	return p.queryTasks(ctx, listTasksByJobQuery, jobId)
}

// latestStateTasksQuery is the same lateral shape as recentStateTasksQuery below,
// with a window of one. DISTINCT ON (agent_id) reads correctly but has to walk
// every state task in the table before it can dedupe them - measured at ~100ms
// over 400k rows, on a dashboard read - whereas the lateral does one indexed
// lookup per agent and stops at the first row.
const latestStateTasksQuery = `
SELECT latest.id, latest.agent_id, latest.job_id, latest.task_type, latest.payload, latest.status, latest.result, latest.error, latest.report, latest.created_at
FROM agents
JOIN LATERAL (
	SELECT ` + taskColumns + `
	FROM tasks t ` + taskStateJoin + `
	WHERE t.agent_id = agents.id
		AND t.task_type = 'state'
	ORDER BY t.created_at DESC
	LIMIT 1
) AS latest ON true
ORDER BY latest.agent_id`

// LatestStateTasks returns the most recent converge (state) task per agent, so
// the dashboard can roll up fleet convergence health without one call per agent.
// Includes dry runs: this is "the last thing this agent was asked to converge".
func (p *Postgres) LatestStateTasks(ctx context.Context) ([]*types.Task, error) {
	return p.queryTasks(ctx, latestStateTasksQuery)
}

// recentStateTasksQuery reads the newest applied converges per agent in one
// round trip. The lateral join is the point: for each agent row it does a single
// index lookup on (task_type, agent_id, created_at DESC) and stops after `limit`
// rows, so the cost is bounded by fleet size times limit rather than by the
// whole task history. The alternative shapes both scan: DISTINCT ON returns only
// one row per agent (too few - the newest converge may be a dry run or a no-op),
// and a window function has to read every state task before it can rank them.
const recentStateTasksQuery = `
SELECT recent.id, recent.agent_id, recent.job_id, recent.task_type, recent.payload, recent.status, recent.result, recent.error, recent.report, recent.created_at
FROM agents
JOIN LATERAL (
	SELECT ` + taskColumns + `
	FROM tasks t ` + taskStateJoin + `
	WHERE t.agent_id = agents.id
		AND t.task_type = 'state'
		-- Still read straight off the task row: 0020 left the flags inline
		-- precisely so this filter never has to reach through the join.
		AND t.payload->>'test' IS DISTINCT FROM 'true'
	ORDER BY t.created_at DESC
	LIMIT $1
) AS recent ON true
ORDER BY recent.agent_id, recent.created_at DESC`

const recentStateTasksByAgentQuery = `
SELECT ` + taskColumns + `
FROM tasks t ` + taskStateJoin + `
WHERE t.agent_id = $2
	AND t.task_type = 'state'
	AND t.payload->>'test' IS DISTINCT FROM 'true'
	-- One primary-key lookup, so the deleted-agent case matches the fleet query
	-- above (which only sees tasks reachable from an agents row).
	AND EXISTS (SELECT 1 FROM agents WHERE agents.id = $2)
ORDER BY t.created_at DESC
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
func (p *Postgres) RecentStateTasks(ctx context.Context, agentId string, limit int) ([]*types.Task, error) {

	if limit <= 0 {
		return []*types.Task{}, nil
	}

	if agentId != "" {
		return p.queryTasks(ctx, recentStateTasksByAgentQuery, limit, agentId)
	}

	return p.queryTasks(ctx, recentStateTasksQuery, limit)
}

func (p *Postgres) queryTasks(ctx context.Context, query string, args ...any) ([]*types.Task, error) {

	rows, err := p.db.QueryContext(ctx, query, args...)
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

// nullableJSON keeps an absent report out of the column as NULL rather than as
// the four bytes "null", which would decode back as a report that exists and
// says nothing.
func nullableJSON(raw json.RawMessage) interface{} {
	if len(raw) == 0 {
		return nil
	}
	return []byte(raw)
}

func scanTask(row rowScanner) (*types.Task, error) {

	task := &types.Task{}
	var payload []byte
	var report []byte

	err := row.Scan(
		&task.Id,
		&task.AgentId,
		&task.JobId,
		&task.TaskType,
		&payload,
		&task.Status,
		&task.Result,
		&task.Error,
		&report,
		&task.CreatedAt,
	)
	if err != nil {
		return nil, err
	}
	if len(report) > 0 {
		task.Report = json.RawMessage(report)
	}

	err = json.Unmarshal(payload, &task.Payload)
	if err != nil {
		return nil, err
	}

	return task, nil
}

// The two statuses are written out rather than bound, and that is what lets
// this use the index built for it.
//
// 0008 added `tasks (created_at) WHERE status IN ('pending', 'running')` for
// this statement specifically. Postgres can only choose a partial index when it
// can prove the query's predicate implies the index's, and a proof over two
// literals is trivial where a proof over two Param nodes is impossible. Bound,
// the implication held only while the planner was building custom plans - and
// this statement runs every thirty seconds forever on a cached prepared
// statement, which is exactly the shape that eventually switches to a generic
// plan and starts sequentially scanning the whole task history on every sweep.
const failStaleTasksQuery = `
UPDATE tasks
SET status = $1, error = $2
WHERE status IN ('pending', 'running') AND created_at < $3`

// FailStaleTasks marks non-terminal (pending or running) tasks created before
// the cutoff as failed, returning how many were affected.
func (p *Postgres) FailStaleTasks(ctx context.Context, cutoff time.Time, reason string) (int, error) {

	result, err := p.db.ExecContext(ctx, failStaleTasksQuery, types.TaskStatusFailed, reason, cutoff)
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
INSERT INTO jobs (id, organisation_id, trigger, function, args, targets, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`

// CreateJob stores the given job.
func (p *Postgres) CreateJob(ctx context.Context, job *types.Job) error {

	args, err := json.Marshal(job.Args)
	if err != nil {
		return err
	}

	_, err = p.db.ExecContext(ctx, insertJobQuery, job.Id, nullableUUID(job.OrganisationId), job.Trigger, job.Function, args, job.Targets, job.CreatedAt)
	return err
}

const getJobQuery = `
SELECT id, organisation_id, trigger, function, args, targets, created_at FROM jobs WHERE id = $1`

// GetJob returns the job with the given ID.
func (p *Postgres) GetJob(ctx context.Context, id string) (*types.Job, error) {

	job, err := scanJob(p.db.QueryRowContext(ctx, getJobQuery, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("job not found")
	}
	return job, err
}

// jobFilter is the WHERE every job listing shares. Organisation scoping lives
// here rather than in the handler: filtering a page after reading it returns
// short pages and a total that describes something the caller cannot see.
//
// FailedOnly is an EXISTS rather than a join, so a job with forty failed agents
// is still one row and the paging stays honest.
const jobFilter = `
WHERE ($1::uuid IS NULL OR organisation_id = $1)
  AND ($2 = '' OR trigger LIKE $2 || '%')
  AND (NOT $3::bool OR EXISTS (
        SELECT 1 FROM tasks WHERE tasks.job_id = jobs.id AND tasks.status = 'failed'))`

const listJobsQuery = `
SELECT id, organisation_id, trigger, function, args, targets, created_at FROM jobs` +
	jobFilter + ` ORDER BY created_at DESC LIMIT $4 OFFSET $5`

const countJobsQuery = `SELECT count(*) FROM jobs` + jobFilter

// ListJobs returns one page of jobs, newest first, with the total behind it.
func (p *Postgres) ListJobs(ctx context.Context, args ListJobsParams) ([]*types.Job, int, error) {

	limit, offset := page(args.Limit, args.Offset, MaxJobs)

	rows, err := p.db.QueryContext(ctx, listJobsQuery,
		nullableUUID(args.OrganisationId), args.Trigger, args.FailedOnly, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	jobs := make([]*types.Job, 0)
	for rows.Next() {
		job, err := scanJob(rows)
		if err != nil {
			return nil, 0, err
		}
		jobs = append(jobs, job)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	var total int
	err = p.db.QueryRowContext(ctx, countJobsQuery,
		nullableUUID(args.OrganisationId), args.Trigger, args.FailedOnly).Scan(&total)
	if err != nil {
		return nil, 0, err
	}
	return jobs, total, nil
}

// JobSummaries rolls up many jobs' tasks in one query, replacing the task query
// per job that made a month of history 8,601 round trips.
//
// The id list is expanded into placeholders rather than passed as an array:
// database/sql has no portable array binding, and the list is bounded by the
// page size, so the statement stays small.
func (p *Postgres) JobSummaries(ctx context.Context, jobIds []string) (map[string]JobSummary, error) {

	summaries := map[string]JobSummary{}
	if len(jobIds) == 0 {
		return summaries, nil
	}

	placeholders := make([]string, len(jobIds))
	arguments := make([]interface{}, len(jobIds))
	for i, id := range jobIds {
		placeholders[i] = fmt.Sprintf("$%d", i+1)
		arguments[i] = id
	}

	query := `
SELECT job_id,
       count(*) FILTER (WHERE status IN ('completed', 'failed')) AS returned,
       count(*) FILTER (WHERE status = 'failed')                 AS failed
FROM tasks
WHERE job_id IN (` + strings.Join(placeholders, ", ") + `)
GROUP BY job_id`

	rows, err := p.db.QueryContext(ctx, query, arguments...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var id string
		var summary JobSummary
		if err := rows.Scan(&id, &summary.Returned, &summary.Failed); err != nil {
			return nil, err
		}
		summaries[id] = summary
	}
	return summaries, rows.Err()
}

func scanJob(row rowScanner) (*types.Job, error) {

	job := &types.Job{}
	var args []byte
	var organisationId uuid.NullUUID

	err := row.Scan(&job.Id, &organisationId, &job.Trigger, &job.Function, &args, &job.Targets, &job.CreatedAt)
	if err != nil {
		return nil, err
	}
	if organisationId.Valid {
		job.OrganisationId = organisationId.UUID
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
func (p *Postgres) SetDesiredState(ctx context.Context, agentId string, state types.DesiredState) error {

	resources, err := json.Marshal(state)
	if err != nil {
		return err
	}

	_, err = p.db.ExecContext(ctx, setDesiredStateQuery, agentId, resources)
	return err
}

const getDesiredStateQuery = `
SELECT resources FROM desired_state WHERE agent_id = $1`

// GetDesiredState returns the desired resources for the given agent; an agent
// without desired state yields an empty state.
//
// Rows written before the JSON tags were renamed still carry the old keys.
func (p *Postgres) GetDesiredState(ctx context.Context, agentId string) (types.DesiredState, error) {

	var resources []byte

	row := p.db.QueryRowContext(ctx, getDesiredStateQuery, agentId)
	err := row.Scan(&resources)
	if errors.Is(err, sql.ErrNoRows) {
		return types.DesiredState{}, nil
	}
	if err != nil {
		return types.DesiredState{}, err
	}

	var state types.DesiredState
	err = types.UnmarshalStoredState(resources, &state)
	if err != nil {
		return types.DesiredState{}, err
	}

	return state, nil
}

// countOpenTasksQuery counts the non-terminal tasks among a set of ids.
//
// = ANY($1) rather than a generated IN list: the ids come from one rollout wave,
// so the set has a different size on nearly every call, and a generated list
// means a different statement text each time - which defeats the statement cache
// and fills postgres's plan cache with one entry per wave size. An array
// parameter is one statement whatever the wave holds.
//
// The two statuses are literals for the same reason FailStaleTasks inlines them:
// it lets the planner prove the partial index on the open set applies.
const countOpenTasksQuery = `
SELECT count(*) FROM tasks
WHERE id = ANY($1) AND status IN ('pending', 'running')`

// CountOpenTasks counts how many of the given tasks are still pending or
// running.
func (p *Postgres) CountOpenTasks(ctx context.Context, taskIds []string) (int, error) {

	if len(taskIds) == 0 {
		return 0, nil
	}

	var open int
	if err := p.db.QueryRowContext(ctx, countOpenTasksQuery, taskIds).Scan(&open); err != nil {
		return 0, err
	}
	return open, nil
}
