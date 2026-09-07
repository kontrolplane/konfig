-- Indexes on the organisation columns that never got one.
--
-- Every org-scoped table carries an index on organisation_id except these four,
-- which is drift rather than a decision: profiles, values, modules, files,
-- reactors, schedules, orchestrations and ssh_hosts all have theirs. agents is
-- the one that matters, because it is the table every listing starts from and
-- the only scoping it has is a column Postgres cannot look up.
--
-- It costs nothing to be wrong about this at two agents - a sequential scan over
-- two rows is the correct plan and the planner will keep choosing it - so this
-- is for the fleet that has a thousand of them, where the same query shape is
-- the hottest unindexed path in the system.
CREATE INDEX IF NOT EXISTS agents_organisation_id_idx ON agents (organisation_id);
CREATE INDEX IF NOT EXISTS users_organisation_id_idx ON users (organisation_id);
CREATE INDEX IF NOT EXISTS teams_organisation_id_idx ON teams (organisation_id);
CREATE INDEX IF NOT EXISTS invitations_organisation_id_idx ON invitations (organisation_id);

-- team_members is keyed (team_id, user_id), so "who is in this team" is indexed
-- and "which teams is this user in" is a sequential scan. The second question is
-- the one asked on every request that resolves a caller's access.
CREATE INDEX IF NOT EXISTS team_members_user_id_idx ON team_members (user_id);
