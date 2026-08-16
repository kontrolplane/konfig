-- The last table the retention sweep scans without an index.
--
-- PruneOldRecords deletes from tasks, jobs, orchestration_runs, and audit_log by
-- created_at on an hourly tick. 0008 covered tasks and jobs; 0007 gave audit_log
-- its own. orchestration_runs was left with only a primary key and an
-- organisation_id index, so every sweep sequentially scans it.
--
-- It grows more slowly than tasks - one row per orchestration run, not one per
-- agent per converge - so this is the cheap tail of that work rather than a
-- pressing problem. But a schedule firing an orchestration every few minutes puts
-- it on the same curve, and an unindexed DELETE holding row locks against live
-- run inserts is the same failure the 0008 header describes.
--
-- created_at leading, because the predicate is a whole-table range with no
-- organisation filter: the sweep is deployment-wide.
CREATE INDEX IF NOT EXISTS orchestration_runs_created_at_idx
    ON orchestration_runs (created_at);
