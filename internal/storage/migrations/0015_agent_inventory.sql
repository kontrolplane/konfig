-- The installed-package inventory each agent last reported.
--
-- Written when a `query packages` task returns, which is the only way it is
-- collected: an inventory is a query result rather than a fact, so it rides the
-- dispatch, targeting and transports that already exist (see
-- internal/agent/inventory.go for why it is not a fact).
--
-- Keyed on (agent_id, package, version) rather than (agent_id, package): a
-- multi-arch Debian host genuinely holds two versions of one name, and a
-- primary key that could not express that would silently drop one of them.
--
-- organisation_id is denormalised onto the row so a scoped read is one query
-- rather than a join against agents on every advisory match, and so an agent
-- deregistered mid-flight does not take its inventory's scope with it.
CREATE TABLE IF NOT EXISTS agent_inventory (
    agent_id        VARCHAR NOT NULL,
    organisation_id UUID NOT NULL,
    ecosystem       VARCHAR NOT NULL,
    package         VARCHAR NOT NULL,
    version         VARCHAR NOT NULL,
    collected_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_id, package, version)
);

-- "which hosts have this package" is the query the table exists for, and it is
-- always scoped to one organisation.
CREATE INDEX IF NOT EXISTS agent_inventory_org_package_idx
    ON agent_inventory (organisation_id, package);
