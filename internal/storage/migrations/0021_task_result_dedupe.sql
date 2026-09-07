-- Stop storing the converge report twice.
--
-- `report->>'text'` is the flat prose a converge produces and `result` was the
-- same string in its own column - byte for byte, on every state task. 0012 added
-- the structured report and kept result "so a consumer reading prose is not
-- broken by the addition", which was right; what it left behind is two copies of
-- the same 700 bytes per converge.
--
-- The column stays. A command task produces output and no report, so result is
-- the only place that output lives - dropping it would lose the return value of
-- every `konfig run`. What changes is that a task carrying a report no longer
-- duplicates it: reads derive prose from the report when there is one and fall
-- back to the column when there is not, so consumers see the same field either
-- way.
--
-- Guarded on equality so a row whose result was never the report's text (a
-- command, or a state task that failed before reporting) is left exactly as it
-- is.
UPDATE tasks
   SET result = ''
 WHERE report IS NOT NULL
   AND report->>'text' = result;
