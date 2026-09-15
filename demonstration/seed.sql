-- Seed the demonstration organisation and a login user, because those are the
-- two things that normally come from a GitHub sign-in and cannot come from git.
--
-- Nothing else is seeded here, and nothing else should be. The profile, the
-- traefik file and service, the beacon and the reactor all live in
-- ./konfig-state and reach the controlplane by being cloned from it
-- (GIT_SOURCE_URL in compose.yaml points at the repository config-source builds
-- out of that directory). gitsync reconciles the organisation to match the
-- repository on every sync, so a reactor row inserted here would be deleted on
-- the first one - config lives in git and nowhere else, in the demonstration as
-- much as in a deployment.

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
