-- The three timestamp columns that were declared without a time zone.
--
-- Everything else in the schema is timestamptz. These three took
-- CURRENT_TIMESTAMP into a naive column, which stores the session's wall clock
-- and discards the offset, so comparing one against a timestamptz applies an
-- implicit conversion using whatever TimeZone the reading session happens to
-- hold. The same comparison can then answer differently for two callers, which
-- is a bug that only shows up once someone connects from another zone or the
-- box crosses a DST boundary.
--
-- The stored values are already UTC (the controlplane and its database both run
-- there), so the conversion states that rather than shifting anything.
ALTER TABLE agent_inventory
  ALTER COLUMN collected_at TYPE TIMESTAMPTZ USING collected_at AT TIME ZONE 'UTC';

ALTER TABLE dispatched_state
  ALTER COLUMN updated_at TYPE TIMESTAMPTZ USING updated_at AT TIME ZONE 'UTC';

ALTER TABLE git_sources
  ALTER COLUMN last_synced_at TYPE TIMESTAMPTZ USING last_synced_at AT TIME ZONE 'UTC';
