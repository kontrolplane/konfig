-- Seed the demonstration org, a login user, the self-heal reactor, and the
-- agent's desired state. (Creating an org and user normally goes through GitHub
-- login; SQL keeps the stack self-contained.)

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

-- The reactor: when any beacon reports a service down, re-converge that agent.
INSERT INTO reactors (organisation_id, name, category, event, action)
VALUES ('00000000-0000-0000-0000-0000000000de', 'traefik-heal', 'beacon', 'service_down', 'converge')
ON CONFLICT DO NOTHING;

-- The agent's desired state: traefik must run, and a beacon watches it every
-- second. On register the agent converges to this (traefik up, beacon armed).
INSERT INTO desired_state (agent_id, resources)
VALUES (
  'demonstration-agent',
  '{"services":[{"name":"traefik","ensure":"running"}],"beacons":[{"name":"traefik-watch","type":"service","service":"traefik","interval":1}]}'
)
ON CONFLICT (agent_id) DO UPDATE SET resources = EXCLUDED.resources;
