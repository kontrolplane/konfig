-- A job records one fleet fan-out but never recorded which tenant asked for it,
-- so /jobs and /jobs/{id} had nothing to filter on: every caller saw every
-- organisation's runs, including the function and target count of work in a
-- fleet they cannot otherwise see.
--
-- Nullable with no backfill on purpose. A job predating this column belongs to
-- an organisation nobody recorded, and guessing one from the tasks underneath it
-- would attribute a run to a tenant on the strength of an agent that may since
-- have been reassigned or deleted. They stay NULL and scope closed: visible in
-- memory mode, invisible to every organisation.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS organisation_id UUID;

-- The list route reads newest-first within one organisation, so the sort has to
-- ride the filter or the index is a lookup followed by a sort of the whole
-- table. Matches the composite shape 0008 established for tasks.
CREATE INDEX IF NOT EXISTS jobs_organisation_id_created_at_idx
    ON jobs (organisation_id, created_at DESC);
