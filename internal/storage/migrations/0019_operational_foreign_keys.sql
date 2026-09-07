-- Referential integrity for the operational tables.
--
-- The declarative half of the schema (users, teams, profiles, values, modules,
-- files, reactors, schedules, orchestrations, ssh_hosts, audit_log) has carried
-- foreign keys from the start. The operational half - agents and everything
-- keyed by an agent - had none at all, so what keeps it consistent is four
-- delete calls spread across two packages in the deregistration handler. Three
-- of those log their error and carry on, outside the transaction that removed
-- the agent, which means a transient failure leaks rows that nothing will ever
-- look at again and nothing reports.
--
-- Cascades move that guarantee into the database, where it cannot be forgotten
-- the next time a table is keyed by agent_id.
--
-- Two relationships are deliberately left alone. tasks.job_id is NOT NULL with
-- an empty-string sentinel for tasks that belong to no job, so it cannot
-- reference jobs until that sentinel becomes NULL. And agent_identities is the
-- enrolment ledger: an identity outlives the agent row on purpose, because
-- revoking one is an explicit act and deleting an agent must not quietly
-- readmit the host that was removed.

-- agent_id is text on agents, tasks and desired_state and varchar on the three
-- tables added later. Postgres treats them identically, so this costs nothing
-- and buys one type for one concept. It is done first because a foreign key
-- reads better between columns that agree.
ALTER TABLE dispatched_state ALTER COLUMN agent_id TYPE TEXT;
ALTER TABLE agent_inventory  ALTER COLUMN agent_id TYPE TEXT;
ALTER TABLE orphaned_state   ALTER COLUMN agent_id TYPE TEXT;

-- Rows that already point at something gone. A constraint cannot be added over
-- them, and they are exactly the leak the cascades exist to stop.
UPDATE agents SET organisation_id = NULL
 WHERE organisation_id IS NOT NULL
   AND organisation_id NOT IN (SELECT id FROM organisations);

UPDATE jobs SET organisation_id = NULL
 WHERE organisation_id IS NOT NULL
   AND organisation_id NOT IN (SELECT id FROM organisations);

DELETE FROM tasks            WHERE agent_id NOT IN (SELECT id FROM agents);
DELETE FROM dispatched_state WHERE agent_id NOT IN (SELECT id FROM agents);
DELETE FROM desired_state    WHERE agent_id NOT IN (SELECT id FROM agents);
DELETE FROM orphaned_state   WHERE agent_id NOT IN (SELECT id FROM agents);
DELETE FROM agent_inventory  WHERE agent_id NOT IN (SELECT id FROM agents)
   OR organisation_id NOT IN (SELECT id FROM organisations);

-- ADD CONSTRAINT has no IF NOT EXISTS, and this runner re-reads every file on a
-- baselined database, so each one is guarded by name.
--
-- By name *and by table*. conname is unique per table, not per database, so a
-- bare `conname = '...'` lookup matches a constraint of that name on any table
-- in any schema - and the query tests each migrate a throwaway schema into the
-- one database KONFIG_TEST_DATABASE_URL points at. The first schema to run
-- created the constraints; every schema migrated after it found the names taken
-- and added nothing, so whether these cascades existed at all depended on the
-- order the tests happened to run in. to_regclass resolves the table through the
-- current search_path, which makes the guard ask the question it meant to ask:
-- does *this* table already carry it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_organisation_id_fkey' AND conrelid = to_regclass('agents')) THEN
    ALTER TABLE agents ADD CONSTRAINT agents_organisation_id_fkey
      FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_organisation_id_fkey' AND conrelid = to_regclass('jobs')) THEN
    ALTER TABLE jobs ADD CONSTRAINT jobs_organisation_id_fkey
      FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tasks_agent_id_fkey' AND conrelid = to_regclass('tasks')) THEN
    ALTER TABLE tasks ADD CONSTRAINT tasks_agent_id_fkey
      FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dispatched_state_agent_id_fkey' AND conrelid = to_regclass('dispatched_state')) THEN
    ALTER TABLE dispatched_state ADD CONSTRAINT dispatched_state_agent_id_fkey
      FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'desired_state_agent_id_fkey' AND conrelid = to_regclass('desired_state')) THEN
    ALTER TABLE desired_state ADD CONSTRAINT desired_state_agent_id_fkey
      FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orphaned_state_agent_id_fkey' AND conrelid = to_regclass('orphaned_state')) THEN
    ALTER TABLE orphaned_state ADD CONSTRAINT orphaned_state_agent_id_fkey
      FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_inventory_agent_id_fkey' AND conrelid = to_regclass('agent_inventory')) THEN
    ALTER TABLE agent_inventory ADD CONSTRAINT agent_inventory_agent_id_fkey
      FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_inventory_organisation_id_fkey' AND conrelid = to_regclass('agent_inventory')) THEN
    ALTER TABLE agent_inventory ADD CONSTRAINT agent_inventory_organisation_id_fkey
      FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE;
  END IF;
END $$;
