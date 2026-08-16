-- An append-only record of who did what to which hosts.
--
-- konfig runs arbitrary shell as root across a fleet, and until now nothing
-- recorded the actor: `jobs` and `tasks` say a command ran and where, never who
-- asked for it. That makes a fleet-wide `konfig run ... command` unattributable
-- after the fact, which is a 1.0 blocker for anyone who has to answer the
-- question during an incident or an audit.
--
-- Not every action has a person behind it: a schedule firing, a reactor reacting
-- to a beacon, and a forge webhook are all legitimate actors. actor_kind names
-- which, and actor_id is set only for `user` (so the FK can stay strict while
-- machine-triggered work still records cleanly).
--
-- TIMESTAMPTZ, unlike the naive columns some older tables use: this is read back
-- by time range and pruned against a Go cutoff, so the offset has to be carried
-- rather than assumed.
CREATE TABLE IF NOT EXISTS audit_log (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,

    -- user | schedule | reactor | webhook | system
    actor_kind      VARCHAR NOT NULL,
    -- Set for actor_kind = 'user'; NULL for machine-triggered work.
    actor_id        UUID REFERENCES users(id) ON DELETE SET NULL,
    -- The actor's email (or the rule's name) captured at the time, so the record
    -- still reads correctly after the user or rule is renamed or removed.
    actor_label     VARCHAR NOT NULL DEFAULT '',

    -- What was attempted, e.g. run.command, agent.converge, agent.delete,
    -- gitsource.sync, secrets.reveal.
    action          VARCHAR NOT NULL,
    -- What it was aimed at: an agent id, a profile name, a selector summary.
    target          VARCHAR NOT NULL DEFAULT '',
    -- Anything structured worth keeping (the selector, the job id, a count).
    -- Never the arguments themselves: a command line can carry a secret.
    detail          JSONB NOT NULL DEFAULT '{}',

    -- success | failure | denied
    outcome         VARCHAR NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    PRIMARY KEY (id)
);

-- The console and API read one organisation's log newest-first, so the index
-- carries the sort as well as the filter.
CREATE INDEX IF NOT EXISTS audit_log_organisation_created_idx
    ON audit_log (organisation_id, created_at DESC);

-- "Every converge anyone ran last week" and "everything this user did" are the
-- two questions asked during an incident.
CREATE INDEX IF NOT EXISTS audit_log_organisation_action_idx
    ON audit_log (organisation_id, action);
CREATE INDEX IF NOT EXISTS audit_log_actor_idx
    ON audit_log (actor_id);

-- Retention prunes by age across the whole table, so the cutoff needs its own
-- index rather than riding the per-organisation one.
CREATE INDEX IF NOT EXISTS audit_log_created_at_idx
    ON audit_log (created_at);
