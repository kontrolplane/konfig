-- The last source-resolved desired state dispatched to each agent. Held in
-- memory for the partial-converge diff; persisted here so that after a
-- controlplane restart the next config-change converge can still send only the
-- changed resources instead of the full state.
CREATE TABLE IF NOT EXISTS dispatched_state (
    agent_id   VARCHAR PRIMARY KEY,
    state      JSONB NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
