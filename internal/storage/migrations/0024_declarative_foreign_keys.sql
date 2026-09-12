-- Referential integrity for the declarative tables, finishing what 0019 started.
--
-- 0019 gave the operational half of the schema - agents and everything keyed by
-- an agent - cascades, on the argument that a guarantee spread across delete
-- calls in two packages is a guarantee nobody can see. The declarative half kept
-- plain REFERENCES with no ON DELETE, which is the same omission wearing the
-- opposite consequence: not a leak, but a delete that cannot run at all.
--
-- Deleting an organisation raised a foreign key violation from whichever of
-- these tables had a row - git_sources for any org pointed at a repository,
-- org_keys for any org that has ever sealed a secret - and because an error
-- inside a transaction poisons it, the commit that followed failed too. The
-- caller in AcceptInvitation discarded both errors, so the whole accept rolled
-- back and the member saw a raw driver message. That handler is fixed to check
-- its errors; this makes the delete it issues one that can succeed.
--
-- An organisation's declared configuration has no meaning without the
-- organisation, so it goes with it.

-- users is the exception, and deliberately. organisation_id is nullable here
-- alone, because a user is a person rather than a piece of an org's config:
-- disposing of an empty organisation must not delete the account of whoever just
-- left it for another one. SET NULL leaves them able to be invited again.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_organisation_id_fkey' AND conrelid = to_regclass('users')) THEN
    ALTER TABLE users DROP CONSTRAINT users_organisation_id_fkey;
  END IF;
  ALTER TABLE users ADD CONSTRAINT users_organisation_id_fkey
    FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE SET NULL;
END $$;

-- The rest cascade. Same guard as 0019 uses: ADD CONSTRAINT has no IF NOT
-- EXISTS, this runner re-reads every file on a baselined database, and conname
-- is unique per table rather than per database - so the lookup is qualified by
-- to_regclass to ask whether *this* table already carries it.
DO $$
DECLARE
  target TEXT;
  tables TEXT[] := ARRAY[
    'invitations', 'teams', 'profiles', 'values', 'modules', 'files',
    'reactors', 'orchestrations', 'orchestration_runs', 'schedules',
    'ssh_hosts', 'git_sources', 'org_keys'
  ];
BEGIN
  FOREACH target IN ARRAY tables LOOP
    IF to_regclass(quote_ident(target)) IS NULL THEN
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = target || '_organisation_id_fkey'
        AND conrelid = to_regclass(quote_ident(target))
    ) THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', target, target || '_organisation_id_fkey');
    END IF;

    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE',
      target, target || '_organisation_id_fkey');
  END LOOP;
END $$;
