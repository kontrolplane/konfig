-- The rest of the naive timestamps.
--
-- 0018 converted the three columns an audit had sampled. It turned out to have
-- sampled the operational tables and missed thirty-two more across the
-- declarative ones - every created_at/updated_at on users, teams, invitations,
-- organisations, profiles, values, modules, files, reactors, schedules,
-- orchestrations, orchestration_runs, ssh_hosts, org_keys and agent_identities.
--
-- One of those is not cosmetic. Retention prunes orchestration_runs with
-- `created_at < $1` against a Go time.Time, which is a timestamptz: comparing it
-- to a naive column makes Postgres reinterpret the stored value in the session's
-- TimeZone, so the same sweep deletes a different set of rows depending on who
-- or what connected. The rest are the same hazard waiting for the first
-- non-UTC reader.
--
-- Written as a loop over the catalogue rather than thirty-two statements so it
-- cannot miss one, and so it is a no-op the second time it runs. schema_migrations
-- is left alone: it is this runner's own bookkeeping, read by nothing else.
--
-- current_schema() rather than a literal 'public'. The ALTER below is
-- unqualified, so it resolves through the search_path and rewrites whatever
-- schema the migration is running in; reading the catalogue for a different one
-- means the loop can miss every column it was meant to convert (a throwaway test
-- schema, where public holds nothing) or name columns that do not exist in the
-- schema being altered. Listing and altering have to agree on which schema they
-- are talking about.
--
-- The stored values are already UTC, so the conversion states that rather than
-- shifting anything.
DO $$
DECLARE
	column_record record;
BEGIN
	FOR column_record IN
		SELECT table_name, column_name
		FROM information_schema.columns
		WHERE table_schema = current_schema()
			AND data_type = 'timestamp without time zone'
			AND table_name <> 'schema_migrations'
		ORDER BY table_name, column_name
	LOOP
		EXECUTE format(
			'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ USING %I AT TIME ZONE ''UTC''',
			column_record.table_name, column_record.column_name, column_record.column_name);
	END LOOP;
END $$;
