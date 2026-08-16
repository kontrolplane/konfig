-- SSH inventory: hosts an org manages over SSH instead of with an agent. Facts
-- are gathered on first connect; the same selectors/profiles/values apply, so a
-- host is targeted exactly like an agent. Declared in konfig.hcl and reconciled
-- on sync, like every other org-scoped object.
CREATE TABLE IF NOT EXISTS ssh_hosts (
    id              UUID DEFAULT gen_random_uuid(),
    organisation_id UUID NOT NULL REFERENCES organisations(id),
    name            VARCHAR NOT NULL,
    address         VARCHAR NOT NULL,
    ssh_user        VARCHAR NOT NULL DEFAULT 'root',
    port            INTEGER NOT NULL DEFAULT 22,
    facts           JSONB NOT NULL DEFAULT '{}',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE (organisation_id, name)
);

CREATE INDEX IF NOT EXISTS ssh_hosts_organisation_id_idx ON ssh_hosts (organisation_id);
