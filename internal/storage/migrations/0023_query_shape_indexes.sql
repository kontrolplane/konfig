-- Indexes for five query shapes that had none.
--
-- Each of these is a filter the code issues on a hot path against a column the
-- planner cannot look up, so the work grows with the table rather than with the
-- answer. They are grouped here because they share that one cause; the reasoning
-- for each is local to it.

-- The agent's content-addressed artifact fetch. GetFileByHash filters
-- (organisation_id, hash), and files carried an index on organisation_id alone -
-- so the hash was rechecked per candidate row, and because content is BYTEA
-- stored inline, every candidate dragged its payload through shared buffers to
-- compare a column beside it. An organisation with two hundred files served a
-- thousand converging agents did two hundred row reads a thousand times over.
CREATE INDEX IF NOT EXISTS files_organisation_hash_idx ON files (organisation_id, hash);

-- ListJobs(FailedOnly) asks "did any task of this job fail" as a correlated
-- EXISTS. tasks_job_id_created_at_idx cannot answer it - status is not in the
-- index - so for a job whose tasks all succeeded, which is the common case,
-- Postgres walked every index entry for that job id and heap-fetched each row to
-- find nothing. A thousand-agent fan-out cost a thousand heap fetches to say
-- "no", and countJobsQuery repeated that for every job in the organisation.
--
-- Partial, for the same reason 0008's tasks_open_created_at_idx is: the rows
-- that matter are a small minority, and an index over only them both answers on
-- the first hit and stays small enough to stay cached.
CREATE INDEX IF NOT EXISTS tasks_failed_job_id_idx ON tasks (job_id) WHERE status = 'failed';

-- ListJobs filters `trigger LIKE $1 || '%'` - "every run of this schedule" - and
-- jobs had no index on trigger at all, so that walked the organisation's history
-- in date order discarding non-matches.
--
-- text_pattern_ops is the part that matters. A default btree on text is ordered
-- by the database's collation, and a prefix LIKE can only use an index ordered
-- by plain byte comparison; without the operator class this index would be built
-- and then never chosen.
CREATE INDEX IF NOT EXISTS jobs_organisation_trigger_created_idx
    ON jobs (organisation_id, trigger text_pattern_ops, created_at DESC);

-- ListOrchestrationRuns filters organisation_id and sorts created_at DESC, and
-- the table carried those as two separate indexes - which means filter, then
-- sort the whole matched set. The composite is the shape 0008 and 0010 already
-- established for tasks and jobs: ordered (filter, sort DESC) so the sort
-- disappears into the scan.
CREATE INDEX IF NOT EXISTS orchestration_runs_organisation_created_idx
    ON orchestration_runs (organisation_id, created_at DESC);

-- Now a strict prefix of the composite above, so it can answer nothing the new
-- index cannot while still costing every write to the table.
DROP INDEX IF EXISTS orchestration_runs_organisation_id_idx;

-- AgentsSharingPublicKey is the clone check on every enrolment: it asks whether
-- any other agent has presented this key. Unindexed, that is a sequential scan
-- of the enrolment ledger per enrolling host - small today, and on the one path
-- where a slow answer is a security answer.
CREATE INDEX IF NOT EXISTS agent_identities_public_key_idx ON agent_identities (public_key);
