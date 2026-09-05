-- What a host still holds that the configuration no longer declares, and which
-- commit a host last converged.
--
-- Two halves of the same question. A declarative system's repository says what
-- should exist; until now deleting a block said nothing at all - the resource
-- stopped being dispatched and stayed on every host that had it. And an
-- operator could see that an agent converged, but not *what* it converged
-- against, so "is this host running the merge from an hour ago" had no answer.

-- The orphan ledger. A ledger and not a view: the entry is computed from the
-- transition out of the partial-converge baseline (dispatched_state), and the
-- next dispatch overwrites that baseline - so a resource's disappearance is
-- observable exactly once and has to be written down when it happens.
--
-- orphaned_at is the first sighting and is never updated, because "undeclared
-- since last month" and "undeclared since this converge" are different facts
-- and the older one is the one worth acting on.
CREATE TABLE IF NOT EXISTS orphaned_state (
    agent_id    VARCHAR NOT NULL,
    resource_id VARCHAR NOT NULL,
    kind        VARCHAR NOT NULL,
    orphaned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_id, resource_id)
);

-- The commit an agent's last successful converge was computed from. Empty for
-- an agent that has not converged since this column existed, which reads as
-- "not known" rather than as a mismatch: an agent that never told us must not
-- render as out of sync any more than it should render as in sync.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS converged_sha VARCHAR NOT NULL DEFAULT '';
