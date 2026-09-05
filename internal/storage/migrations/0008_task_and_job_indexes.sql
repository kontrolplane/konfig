-- Indexes for the two append-only history tables.
--
-- `tasks` and `jobs` were created with a primary key and nothing else, so every
-- hot read was a sequential scan over the whole history: ListTasksByJob runs
-- every 100ms per open SSE job stream, FailStaleTasks every 30s, the converge
-- roll-up on each dashboard load, and the retention sweep hourly. With the drift
-- check writing one task per agent per 5 minutes and RETENTION_DAYS defaulting
-- to keep-everything, a 200-agent fleet crosses a million rows in three weeks
-- and those scans quietly invert konfig's "quick" pillar.
--
-- Every index below is composite where the query filters on one column and sorts
-- on another: a single-column index on the filter still leaves a sort over the
-- matched set, and Postgres can walk a (filter, created_at DESC) index in
-- exactly the order the query asks for, so the sort disappears too. Each index
-- names the query it exists for.
--
-- These are plain (non-CONCURRENT) CREATE INDEX statements because the migration
-- runner wraps each file in a transaction; they take a lock that blocks writes
-- to `tasks` for the duration of the build. On an existing table that is seconds,
-- at startup, once. An operator upgrading a very large deployment who cannot
-- afford that can build the same indexes CONCURRENTLY by hand first: the
-- IF NOT EXISTS clauses then make this migration a no-op that only records its
-- version.

-- ListTasksByJob: WHERE job_id = $1 ORDER BY created_at DESC. The 100ms SSE
-- poll, so the highest-frequency read in the system.
CREATE INDEX IF NOT EXISTS tasks_job_id_created_at_idx
    ON tasks (job_id, created_at DESC);

-- ListTasksByAgent: WHERE agent_id = $1 ORDER BY created_at DESC (the agent
-- task history), and DeleteAgent's DELETE ... WHERE agent_id = $1.
CREATE INDEX IF NOT EXISTS tasks_agent_id_created_at_idx
    ON tasks (agent_id, created_at DESC);

-- The converge roll-ups: LatestStateTasks (DISTINCT ON (agent_id) ... WHERE
-- task_type = 'state' ORDER BY agent_id, created_at DESC) and RecentStateTasks
-- (per-agent lateral, newest first). Leading with task_type lets both read this
-- index in order with no sort: the DISTINCT ON walks agent_id groups and stops
-- at the first row of each, and the lateral does one equality lookup per agent
-- with a LIMIT. The plain tasks_agent_id_created_at_idx above cannot serve the
-- fleet-wide shape, because it would still have to filter task_type per row and
-- resort by agent_id.
CREATE INDEX IF NOT EXISTS tasks_type_agent_id_created_at_idx
    ON tasks (task_type, agent_id, created_at DESC);

-- PruneOldRecords: DELETE FROM tasks WHERE created_at < $1, hourly. A range
-- predicate over the whole table with no other filter, so it wants created_at
-- on its own rather than as the trailing column of the composites above.
CREATE INDEX IF NOT EXISTS tasks_created_at_idx
    ON tasks (created_at);

-- FailStaleTasks: WHERE status IN ('pending','running') AND created_at < $1,
-- every 30s. Deliberately a partial index rather than the tasks (status)
-- suggested by the roadmap: status has three values and virtually every row is
-- terminal, so a full index on it is large, low-selectivity, and the planner
-- would ignore it. Indexing only the non-terminal rows keeps this index roughly
-- the size of the in-flight set (tens of rows on an idle fleet) and lets the
-- sweep read the exact rows it is going to update. Rows leave the index when
-- they complete or are failed by the sweep itself, so it self-prunes.
CREATE INDEX IF NOT EXISTS tasks_open_created_at_idx
    ON tasks (created_at)
    WHERE status IN ('pending', 'running');

-- ListJobs: ORDER BY created_at DESC with a bound, and the same hourly
-- PruneOldRecords range delete. One index serves both directions.
CREATE INDEX IF NOT EXISTS jobs_created_at_idx
    ON jobs (created_at DESC);
