CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS agents (
    id        TEXT PRIMARY KEY,
    name      TEXT NOT NULL DEFAULT '',
    status    TEXT NOT NULL,
    last_seen TIMESTAMPTZ NOT NULL,
    facts     JSONB NOT NULL DEFAULT '{}'
);

ALTER TABLE agents ADD COLUMN IF NOT EXISTS facts JSONB NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS tasks (
    id         TEXT PRIMARY KEY,
    agent_id   TEXT NOT NULL,
    task_type  TEXT NOT NULL,
    payload    JSONB NOT NULL DEFAULT '{}',
    status     TEXT NOT NULL,
    result     TEXT NOT NULL DEFAULT '',
    error      TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS job_id TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS jobs (
    id         TEXT PRIMARY KEY,
    function   TEXT NOT NULL,
    args       JSONB NOT NULL DEFAULT '{}',
    targets    INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS desired_state (
    agent_id  TEXT PRIMARY KEY,
    resources JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS organisations (
    id UUID DEFAULT gen_random_uuid(),
    name VARCHAR NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS users (
    id UUID DEFAULT gen_random_uuid(),
    organisation_id UUID,
    email VARCHAR UNIQUE NOT NULL,
    first_name VARCHAR,
    last_name VARCHAR,
    avatar TEXT,
    avatar_color TEXT,
    role TEXT NOT NULL DEFAULT 'owner',
    provider VARCHAR NOT NULL DEFAULT 'github',
    provider_user_id VARCHAR,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    FOREIGN KEY (organisation_id) REFERENCES organisations(id),
    CONSTRAINT users_provider_unique UNIQUE (provider, provider_user_id)
);

CREATE TABLE IF NOT EXISTS teams (
    id UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL,
    name VARCHAR NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    FOREIGN KEY (organisation_id) REFERENCES organisations(id)
);

CREATE TABLE IF NOT EXISTS team_members (
    team_id UUID NOT NULL,
    user_id UUID NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (team_id, user_id),
    FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS invitations (
    id UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL,
    email VARCHAR NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    team_id UUID,
    token VARCHAR NOT NULL UNIQUE,
    invited_by_user_id UUID,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP NOT NULL,

    PRIMARY KEY (id),
    FOREIGN KEY (organisation_id) REFERENCES organisations(id),
    FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS agent_teams (
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    team_id  UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    PRIMARY KEY (agent_id, team_id)
);

CREATE INDEX IF NOT EXISTS agent_teams_team_id_idx ON agent_teams (team_id);

-- An agent belongs to an organisation, resolved from its enrolment token.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS organisation_id UUID;

-- Per-organisation agent enrolment token (agents present it as AGENT_TOKEN).
ALTER TABLE organisations ADD COLUMN IF NOT EXISTS agent_token TEXT;

-- Profiles: named configuration documents applied to every agent their
-- selector matches, within one organisation.
CREATE TABLE IF NOT EXISTS profiles (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES organisations(id),
    name            VARCHAR NOT NULL,
    selector        JSONB NOT NULL DEFAULT '{"requirements":[]}',
    document        TEXT NOT NULL,
    priority        INTEGER NOT NULL DEFAULT 0,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS profiles_organisation_id_idx ON profiles (organisation_id);

-- Values: org-scoped data targeted at agents by selector, merged and exposed
-- to config templates as the `value` variable.
CREATE TABLE IF NOT EXISTS values (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES organisations(id),
    name            VARCHAR NOT NULL,
    selector        JSONB NOT NULL DEFAULT '{"requirements":[]}',
    data            JSONB NOT NULL DEFAULT '{}',
    priority        INTEGER NOT NULL DEFAULT 0,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS values_organisation_id_idx ON values (organisation_id);

-- Modules: reusable, parameterised config documents that profiles include.
CREATE TABLE IF NOT EXISTS modules (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES organisations(id),
    name            VARCHAR NOT NULL,
    document        TEXT NOT NULL,
    parameters      JSONB NOT NULL DEFAULT '[]',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE (organisation_id, name)
);

CREATE INDEX IF NOT EXISTS modules_organisation_id_idx ON modules (organisation_id);

-- HCL is the only config format, so the `format` column was dropped. Remove it
-- from databases created before that change.
ALTER TABLE profiles DROP COLUMN IF EXISTS format;
ALTER TABLE modules DROP COLUMN IF EXISTS format;

-- Files: the org file store. A `file` resource references an entry with
-- source = "konfig://<name>"; the controlplane inlines the content at dispatch.
-- ponytail: content lives in a BYTEA column: fine for config artifacts;
-- move to object storage if multi-MB blobs show up.
CREATE TABLE IF NOT EXISTS files (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES organisations(id),
    name            VARCHAR NOT NULL,
    hash            VARCHAR NOT NULL,
    size            BIGINT NOT NULL,
    content         BYTEA NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE (organisation_id, name)
);

CREATE INDEX IF NOT EXISTS files_organisation_id_idx ON files (organisation_id);

-- Git sources: an org points at a git repo; the controlplane polls it and syncs
-- its files/ directory into the file store above (config as code, no API pushes).
-- ponytail: one repo per org, additive sync (removed files aren't pruned yet).
CREATE TABLE IF NOT EXISTS git_sources (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL UNIQUE REFERENCES organisations(id),
    repo            VARCHAR NOT NULL,
    branch          VARCHAR NOT NULL DEFAULT 'main',
    last_sha        VARCHAR NOT NULL DEFAULT '',
    last_synced_at  TIMESTAMP,
    last_error      TEXT NOT NULL DEFAULT '',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id)
);

-- Webhook capability token for git sources (POST /git-source/webhook/{secret}).
-- Empty for sources set before the column existed; re-set the source to get one.
ALTER TABLE git_sources ADD COLUMN IF NOT EXISTS webhook_secret TEXT NOT NULL DEFAULT '';

-- Profiles can include modules (with argument values).
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS includes JSONB NOT NULL DEFAULT '[]';

-- Reactors map a fleet event pattern to an action (converge / run / webhook).
CREATE TABLE IF NOT EXISTS reactors (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES organisations(id),
    name            VARCHAR NOT NULL,
    category        VARCHAR NOT NULL DEFAULT '',
    event           VARCHAR NOT NULL DEFAULT '',
    action          VARCHAR NOT NULL,
    function        VARCHAR NOT NULL DEFAULT '',
    args            JSONB NOT NULL DEFAULT '{}',
    webhook_url     VARCHAR NOT NULL DEFAULT '',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE (organisation_id, name)
);

CREATE INDEX IF NOT EXISTS reactors_organisation_id_idx ON reactors (organisation_id);

-- Orchestrations are ordered, multi-agent workflows; a run records one execution.
CREATE TABLE IF NOT EXISTS orchestrations (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES organisations(id),
    name            VARCHAR NOT NULL,
    steps           JSONB NOT NULL DEFAULT '[]',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE (organisation_id, name)
);

CREATE INDEX IF NOT EXISTS orchestrations_organisation_id_idx ON orchestrations (organisation_id);

CREATE TABLE IF NOT EXISTS orchestration_runs (
    id               UUID DEFAULT gen_random_uuid(),
    organisation_id  UUID NOT NULL REFERENCES organisations(id),
    orchestration_id UUID NOT NULL,
    name             VARCHAR NOT NULL,
    status           VARCHAR NOT NULL,
    steps            JSONB NOT NULL DEFAULT '[]',
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS orchestration_runs_organisation_id_idx ON orchestration_runs (organisation_id);

-- Schedules fire a target (a run or an orchestration) on a cron expression.
CREATE TABLE IF NOT EXISTS schedules (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES organisations(id),
    name            VARCHAR NOT NULL,
    cron            VARCHAR NOT NULL,
    kind            VARCHAR NOT NULL,
    target          JSONB NOT NULL DEFAULT '{}',
    last_run_at     TIMESTAMP,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE (organisation_id, name)
);

CREATE INDEX IF NOT EXISTS schedules_organisation_id_idx ON schedules (organisation_id);
