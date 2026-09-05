-- Per-agent identity, so the organisation's enrolment token stops being the
-- credential every agent uses forever.
--
-- Before this, one token was shared by the whole organisation and did three jobs
-- at once: proof a host may join, proof of which host it is, and the ongoing
-- credential on every heartbeat. Anyone holding it could claim an agent id
-- already in the fleet and be sent that agent's rendered desired state, opened
-- secrets included.
--
-- agent_id is the primary key rather than a surrogate: an agent id is already
-- unique across a deployment (it defaults to the hostname), and making it the
-- key is what makes "this id already belongs to a different public key" a
-- constraint rather than a check somebody has to remember to write.
    -- The public key the agent generated on first boot, base64. Recorded so a
    -- second host presenting the same id with a different key is refused.
    -- sha256 of the issued credential. The controlplane only ever compares it,
    -- so storing it reversibly would add an exfiltration path worth nothing.
    -- 'accepted' or 'pending'; pending is only reachable when a deployment turns
    -- the acceptance gate on, and holds no credential until an operator approves.
CREATE TABLE IF NOT EXISTS agent_identities (
    agent_id        TEXT PRIMARY KEY,
    organisation_id UUID NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
    public_key      TEXT NOT NULL,
    credential_hash TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'accepted',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    accepted_at     TIMESTAMP
);

-- The console lists an organisation's agents awaiting approval, and every
-- authorisation reads by agent_id (the primary key already serves that).
CREATE INDEX IF NOT EXISTS agent_identities_organisation_status_idx
    ON agent_identities (organisation_id, status);
