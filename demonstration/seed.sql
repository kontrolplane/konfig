-- Seed the demonstration org and a login user so the stack is self-contained
-- (creating an org and user normally goes through GitHub login). Everything an
-- agent converges to comes from the git source (set GIT_SOURCE_URL), not from
-- here.

INSERT INTO organisations (id, name)
VALUES ('00000000-0000-0000-0000-0000000000de', 'demonstration')
ON CONFLICT DO NOTHING;

UPDATE organisations SET agent_token = 'demonstration-agent-token'
WHERE id = '00000000-0000-0000-0000-0000000000de';

-- A default team and an owner who logs in with basic auth (admin / admin, set
-- via BASIC_AUTH_* on the controlplane). provider_user_id must match the login
-- username so BasicLogin resolves to this org instead of a fresh personal one.
INSERT INTO teams (id, organisation_id, name)
VALUES ('00000000-0000-0000-0000-0000000000d7', '00000000-0000-0000-0000-0000000000de', 'default')
ON CONFLICT DO NOTHING;

INSERT INTO users (id, organisation_id, email, first_name, role, provider, provider_user_id)
VALUES ('00000000-0000-0000-0000-0000000000d5', '00000000-0000-0000-0000-0000000000de',
        'admin', 'admin', 'owner', 'basic', 'admin')
ON CONFLICT DO NOTHING;

INSERT INTO team_members (team_id, user_id)
VALUES ('00000000-0000-0000-0000-0000000000d7', '00000000-0000-0000-0000-0000000000d5')
ON CONFLICT DO NOTHING;
