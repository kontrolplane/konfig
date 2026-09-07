-- Content-addressed converge payloads.
--
-- A state task's payload is {state, source_sha, fast, test}, and `state` is the
-- entire desired state for that host: 6.7KB of JSON, averaged. It is written
-- again in full on every converge, so an agent on a thirty-minute interval
-- writes the same document forty-eight times a day. Measured on a two-agent
-- demo fleet: 862 task rows, 13 distinct payloads. The table was 66 copies deep
-- and growing linearly with time rather than with the configuration.
--
-- The state moves into a table keyed by its own hash and the task keeps a
-- reference. The rest of the payload stays inline, deliberately: `test` and
-- `fast` are what the dashboard's lateral joins filter on, and pushing those
-- behind a join would make the fleet-wide converge read pay for the fix.
--
-- Reads reassemble the original payload shape in SQL, so nothing above the
-- storage layer knows this happened.
CREATE TABLE IF NOT EXISTS task_states (
	hash       TEXT PRIMARY KEY,
	state      JSONB NOT NULL,
	created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS state_hash TEXT;

-- Retention prunes tasks by age and then sweeps the states nothing references,
-- so this index is what makes "is anything still pointing at this hash" cheap.
CREATE INDEX IF NOT EXISTS tasks_state_hash_idx ON tasks (state_hash);

-- jsonb renders to text canonically (keys sorted, whitespace fixed), so two
-- equal states hash equal without normalising anything by hand. The writer in
-- storage hashes the same way, over the same Postgres-rendered text rather than
-- over its own JSON encoding - Go emits {"a":1} where Postgres emits {"a": 1},
-- so hashing on the Go side would put a second copy of every state in this table
-- the first time an agent converged after the migration.
INSERT INTO task_states (hash, state)
SELECT DISTINCT
       encode(sha256(convert_to((payload->'state')::text, 'UTF8')), 'hex'),
       payload->'state'
FROM tasks
WHERE payload ? 'state'
ON CONFLICT (hash) DO NOTHING;

UPDATE tasks
   SET state_hash = encode(sha256(convert_to((payload->'state')::text, 'UTF8')), 'hex'),
       payload    = payload - 'state'
 WHERE payload ? 'state';

DO $$
BEGIN
  -- Qualified by table as well as by name: conname is unique per table, so a
  -- bare name match would find this constraint on another schema's tasks and
  -- skip creating it here. See the note in 0019.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tasks_state_hash_fkey' AND conrelid = to_regclass('tasks')) THEN
    ALTER TABLE tasks ADD CONSTRAINT tasks_state_hash_fkey
      FOREIGN KEY (state_hash) REFERENCES task_states(hash);
  END IF;
END $$;
