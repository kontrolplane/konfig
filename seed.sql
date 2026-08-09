-- Seed for `make up`: an "example" organisation whose git source is the mounted
-- konfig-state repository, plus a basic-auth owner so you can log in. The agents
-- enrol into this organisation with its agent token and match konfig-state's
-- role profiles. Applied by the seed service in compose.yaml after the
-- controlplane has created the schema.

INSERT INTO organisations (id, name)
VALUES ('00000000-0000-0000-0000-0000000000e1', 'example')
ON CONFLICT DO NOTHING;

UPDATE organisations SET agent_token = 'example-agent-token'
WHERE id = '00000000-0000-0000-0000-0000000000e1';

INSERT INTO teams (id, organisation_id, name)
VALUES ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e1', 'default')
ON CONFLICT DO NOTHING;

-- Owner who logs in with basic auth (admin / admin, set via BASIC_AUTH_* on the
-- controlplane). provider_user_id must match the login username so BasicLogin
-- resolves to this organisation.
INSERT INTO users (id, organisation_id, email, first_name, role, provider, provider_user_id)
VALUES ('00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000e1',
        'admin', 'admin', 'owner', 'basic', 'admin')
ON CONFLICT DO NOTHING;

INSERT INTO team_members (team_id, user_id)
VALUES ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e3')
ON CONFLICT DO NOTHING;

-- The git source: the controlplane clones /konfig-state (mounted from the
-- sibling checkout) and reconciles its profiles, values, and modules on the
-- two-minute poll loop.
INSERT INTO git_sources (organisation_id, repo, branch)
VALUES ('00000000-0000-0000-0000-0000000000e1', '/konfig-state', 'main')
ON CONFLICT DO NOTHING;
