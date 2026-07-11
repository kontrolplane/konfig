-- Seed the demo org, the self-heal reactor, and the agent's desired state.
-- (Creating an org normally goes through GitHub login; SQL keeps the demo
-- self-contained.)

INSERT INTO organisations (id, name)
VALUES ('00000000-0000-0000-0000-0000000000de', 'demo')
ON CONFLICT DO NOTHING;

UPDATE organisations SET agent_token = 'demo-agent-token'
WHERE id = '00000000-0000-0000-0000-0000000000de';

-- The reactor: when any beacon reports a service down, re-converge that agent.
INSERT INTO reactors (organisation_id, name, category, event, action)
VALUES ('00000000-0000-0000-0000-0000000000de', 'traefik-heal', 'beacon', 'service_down', 'converge')
ON CONFLICT DO NOTHING;

-- The agent's desired state: traefik must run, and a beacon watches it every
-- second. On register the agent converges to this (traefik up, beacon armed).
INSERT INTO desired_state (agent_id, resources)
VALUES (
  'demo-agent',
  '{"services":[{"name":"traefik","ensure":"running"}],"beacons":[{"name":"traefik-watch","type":"service","service":"traefik","interval":1}]}'
)
ON CONFLICT (agent_id) DO UPDATE SET resources = EXCLUDED.resources;
