# roadmap

## done

- [x] working compose stack (controlplane, agent, nats, postgres) — `make up` works on a fresh clone
- [x] hardened message handling — malformed messages are dropped, not panics; agents flip offline after missed heartbeats
- [x] postgres persistence behind a `Storage` interface (in-memory kept for dev/tests)
- [x] declarative `file` resource with idempotent check-then-apply on the agent
- [x] config formats: HCL (bake-style blocks) and Jinja-templated YAML (salt-style)
- [x] fact-based targeting via **profiles**: org-scoped config documents with a
  **selector** (requirements over agent facts — `equals`/`not_equals`/`matches`/`in`/`exists`)
  matched at converge time; per-agent apply layered on top as an override. Agents
  enrol into an org with its agent token. (salt top-file / grain-match equivalent)
- [x] **state requisites** — `require`/`watch`/`onchanges` between resources; converge
  dispatches one ordered state run per agent, the agent topo-sorts and propagates
  change (a watch restarts a service). (salt requisites)
- [x] **value** — org-scoped data targeted by selector, merged and exposed to
  config templates as `value.<key>`. HCL is now Jinja-rendered too. (salt value)
- [x] **dry-run** — `test` state runs report what would change without writing;
  per-agent and per-profile (fleet preview). (salt test=True)
- [x] **modules** — reusable parameterised config bundles profiles include with
  args, rendered with a `params.<name>` map. (salt modules)

## next

### 1. desired state + reconciliation
- [x] store parsed resources per agent in postgres (`desired_state` table)
- [x] re-issue desired state when an agent reconnects (agent ID defaults to hostname, salt-style, so identity survives restarts)
- [x] periodic drift check: desired state re-applied every 5 minutes, reports changed/unchanged
- [x] `GET /agents/{id}/state` to inspect an agent's desired state

### 2. auth
- [x] NATS token auth in the compose setup (`NATS_TOKEN`)
- [x] controlplane verifies a shared secret on agent register + heartbeat (`AGENT_TOKEN`); empty disables the check
- [ ] agents still execute arbitrary shell as root — treat the token as a fence, not a sandbox

### 3. template variables (facts)
- [x] agents report facts (hostname, os, arch) with registration/heartbeat
- [x] facts become the Jinja render context (`{{ hostname }}`)
- [x] operator-supplied vars in the apply request (`?vars=<json>`, value-style; overlaid on facts)

### 4. github auth + org/teams/users (ported from kontrolplane)
- [x] github oauth flow (login redirect, callback, CSRF state cookie), HS256 JWT in the `Authorization` cookie
- [x] JWT auth middleware guarding all API routes; auth active only in postgres mode (`make run-controlplane`/memory stays open)
- [x] users, organisations, teams, team_members, invitations tables; first login provisions a personal org + default team (owner)
- [x] `/user`, `/organisation/members`, `/teams`, `/invitations` API — role guards (owner/admin managers), last-owner protection, org-scoped queries
- [x] agents linked to teams (`agent_teams`), `GET`/`PUT /agents/{id}/teams`
- [ ] operator supplies `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` to enable login (see `.env.example`)

### 5. more resource types
- [x] `package` (present/absent) — detects apk/apt/dnf/yum, idempotent check-then-apply
- [x] `service` (running/stopped) — detects systemctl/rc-service/service
- [x] `owner`/`group` on the `file` resource (chown, part of the drift check)
- [x] desired state generalised to `{files, packages, services}`, all reconciled + drift-checked

### 6. web client
- [x] React client (ported from kontrolplane): dashboard, agent list, agent detail with tasks/state/apply tabs
- [x] delete/deregister agents from the UI (`DELETE /agents/{id}`, cascades tasks + desired state)
- [x] login page + route guard, org/teams/users access pages, account page, invite-accept
- [x] agent run tab (shell), settings tab (team assignment + deregister), task-detail dialog

### 7. operational hardening (as it earns its place)
- [ ] NATS JetStream for delivery to offline agents
- [ ] task start ack (today `running` just means dispatched)
- [x] task timeouts — running tasks older than 5 min are swept to `failed` (no result from agent)
- [x] CI: GitHub Actions — backend build/vet/test/gofmt, client typecheck/build/lint, compose e2e smoke (health + auth boundary + client up)
- [x] `GET /agents/{id}/tasks` task history endpoint (+ `GET /agents/{id}`, CORS for the client)

## deliberately skipped (until demand)

web UI, RBAC, HA controlplane, salt state-module compatibility, migration tooling (single schema file suffices until a second migration)
