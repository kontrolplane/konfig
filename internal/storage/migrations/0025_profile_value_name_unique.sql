-- One profile and one value per name per organisation.
--
-- modules, files, reactors, orchestrations, schedules and ssh_hosts all declare
-- UNIQUE (organisation_id, name). profiles and values - the two tables that
-- actually decide what converges onto a host - did not, and the git reconciler
-- assumes they do: reconcileProfiles keys both its current map and its id map on
-- the name, so two rows sharing one name collapse into a single entry and only
-- one of the two ids is ever visible to the delete pass.
--
-- That makes the duplicate unreachable through the only interface that manages
-- profiles. Removing the block from konfig.hcl deletes one row; the survivor
-- keeps matching agents and keeps converging its resources onto every host its
-- selector hits, with nothing in the repository to explain why. "Delete a block
-- and the object goes with it" is the property the whole git-as-source-of-truth
-- design rests on, and this is the one place it did not hold.
--
-- Duplicates needed no API write to appear: each reconcile step is its own
-- autocommit statement, and the syncer has both a poll loop and a webhook
-- endpoint, so a webhook firing during a poll - or two controlplanes, which the
-- advisory lock in the migration runner exists to support - could both read an
-- org without the profile and both create it.

-- Collapse what is already there, keeping the most recently updated row of each
-- name. ctid breaks the tie when two rows carry the same timestamp, which is
-- what a double-write race produces.
DELETE FROM profiles a
 USING profiles b
 WHERE a.organisation_id = b.organisation_id
   AND a.name = b.name
   AND (a.updated_at, a.ctid) < (b.updated_at, b.ctid);

DELETE FROM values a
 USING values b
 WHERE a.organisation_id = b.organisation_id
   AND a.name = b.name
   AND (a.updated_at, a.ctid) < (b.updated_at, b.ctid);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_organisation_name_key' AND conrelid = to_regclass('profiles')) THEN
    ALTER TABLE profiles ADD CONSTRAINT profiles_organisation_name_key UNIQUE (organisation_id, name);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'values_organisation_name_key' AND conrelid = to_regclass('values')) THEN
    ALTER TABLE values ADD CONSTRAINT values_organisation_name_key UNIQUE (organisation_id, name);
  END IF;
END $$;
