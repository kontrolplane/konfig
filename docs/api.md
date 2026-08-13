# http api reference

The controlplane exposes a JSON HTTP API. It is the single backend for both the CLI and the web UI; both talk to the same routes described here.

Auth works like this. Sign-in issues a JWT, stored in the `Authorization` cookie. In postgres mode authentication is active, so every route except the ones marked **public** needs that cookie. Routes marked **org-scoped** act only on the caller's organisation. In in-memory/no-auth mode authentication is off and every route is open. See [deployment](deployment.md).

Default port `10720` (compose): adjust to your `PORT`.

## health & auth

Liveness check and the GitHub OAuth sign-in flow.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/health` | Liveness. **Public.** |
| `GET` | `/metrics` | Prometheus metrics (`konfig_up`, `konfig_agents{status}`). **Public.** |
| `POST` | `/authentication/login` | HTTP Basic sign-in, returns a token. **Public.** Registered only when `BASIC_AUTH_USER`/`BASIC_AUTH_PASSWORD` are set. |
| `GET` | `/authentication/methods` | Which sign-in methods this deployment offers (`enabled`, `github`, `basic`), so the console renders only what works. **Public.** |
| `GET` | `/authentication/github` | Start GitHub OAuth. **Public.** |
| `GET` | `/authentication/github/callback` | OAuth callback. **Public.** |
| `POST` | `/authentication/logout` | Clear the session. **Public.** |

## agents & tasks

Inspect registered agents and run one-off tasks against them.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/agents` | List agents |
| `GET` | `/agents/{id}` | Agent detail |
| `DELETE` | `/agents/{id}` | Deregister (cascades tasks + state) |
| `GET` | `/agents/{id}/tasks` | Task history |
| `POST` | `/agents/{id}/tasks` | Dispatch a one-off task (JSON `{task_type, payload}`: `ping`, `shell`, `package`, `service`, `file`, `file_read`, `state`) |
| `GET` | `/agents/tasks/latest` | Latest state task per agent |
| `POST` | `/agents/{id}/apply` | Apply an HCL config document (raw body) |
| `POST` | `/agents/{id}/test` | Dry-run the agent's desired state |
| `GET` | `/agents/{id}/state` | Effective desired state + `sources` (per-resource origin: manual/profile/module) |
| `GET` | `/agents/{id}/profiles` | Profiles currently matching |
| `GET`/`PUT` | `/agents/{id}/teams` | Team assignment |
| `GET` | `/tasks/{id}` | Task status/result |

## fleet execution

Run a function across many agents at once and read back the results.

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/run` | Targeted execution: selector + function, fans out over NATS |
| `GET` | `/jobs` | List jobs |
| `GET` | `/jobs/{id}` | Job with per-agent results |
| `GET` | `/jobs/{id}/stream` | Server-sent events: a `result` per agent, then `done` |

## events

Live stream of fleet activity.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/events/stream` | Server-sent events: a tail of fleet [events](events.md), scoped to the caller's org (whole fleet when auth is off). `?history=N` replays the last N stored events (oldest first) before the live tail, when the NATS server has JetStream |

## reactors (org-scoped)

Event→action rules. See [reactors](events.md#reactors). **Read-only**: reactors are declared as `reactor` blocks in the git source's `konfig.hcl` and reconciled on sync.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/reactors` | List reactors |
| `GET` | `/reactors/{id}` | One reactor |

## orchestration (org-scoped)

Ordered multi-agent workflows and their runs. See [orchestration](orchestration.md). Definitions are **read-only**: orchestrations are declared as `orchestration` blocks in the git source's `konfig.hcl`. Running one remains an API action (a trigger, not a definition).

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/orchestrations` | List orchestrations |
| `GET` | `/orchestrations/{id}` | One orchestration |
| `POST` | `/orchestrations/{id}/run` | Start a run (returns the run; steps execute in the background) |
| `GET` | `/orchestration-runs` | List runs |
| `GET` | `/orchestration-runs/{id}` | One run, with per-step results |

## schedules (org-scoped)

Cron-triggered runs and orchestrations. See [scheduling](orchestration.md#scheduling). **Read-only**: schedules are declared as `schedule` blocks in the git source's `konfig.hcl`.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/schedules` | List schedules |
| `GET` | `/schedules/{id}` | One schedule |

## ssh inventory (org-scoped)

Hosts managed over SSH instead of with an agent. **Read-only**: declared as `ssh_host` blocks in the git source's `konfig.hcl` and reconciled on sync.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/ssh-hosts` | List the SSH inventory |

## configuration (org-scoped)

Profiles, values, and modules that define desired agent state. These are **read-only** over the API: they are declared in a `konfig.hcl` manifest in the org's [git source](file-store.md#git-source-config-as-code) and reconciled by the controlplane. There are no create/update/delete endpoints.

| Method | Path | Resource |
|--------|------|----------|
| `GET` | `/profiles` | [profiles](profiles-values-modules.md) |
| `POST` | `/profiles/{id}/converge` | Converge matching agents now |
| `POST` | `/profiles/{id}/test` | Dry-run on matching agents |
| `GET` | `/values` | Values |
| `GET` | `/modules` | Modules |

## file store & git source (org-scoped)

Store artifacts and point the org at a git source.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/files` | List artifacts (metadata) |
| `PUT` | `/files/{name}` | Upload/replace (raw body) |
| `GET` | `/files/{name}` | Download content |
| `DELETE` | `/files/{name}` | Remove |
| `GET`/`PUT`/`DELETE` | `/git-source` | Configure the org git source |
| `POST` | `/git-source/sync` | Trigger a sync now |
| `POST` | `/git-source/webhook/{secret}` | Push-triggered sync; a public capability URL (no session), the secret comes from `GET /git-source` |

Agents fetch `konfig://` content over NATS (`artifacts.get` request/reply), not HTTP: see [file store](file-store.md).

## organisation, teams & users (org-scoped)

Manage the caller's account, org members, teams, invitations, and agent tokens.

| Method | Path |
|--------|------|
| `GET`/`PATCH` | `/user` |
| `GET` | `/organisation/members` |
| `PATCH`/`DELETE` | `/organisation/members/{user_id}` |
| `GET`/`POST` | `/teams` |
| `PATCH`/`DELETE` | `/teams/{team_id}` |
| `GET`/`POST` | `/teams/{team_id}/members` |
| `DELETE` | `/teams/{team_id}/members/{user_id}` |
| `GET` | `/teams/{team_id}/agents` |
| `GET`/`POST` | `/invitations` |
| `DELETE` | `/invitations/{invitation_id}` (revoke) |
| `GET`/`POST` | `/invitations/{token}`, `/invitations/{token}/accept` (**public**: view and accept an invitation by token) |
| `GET`/`POST` | `/organisation/agent-token` |
| `GET` | `/organisation/sealing-key` (public key for [`konfig seal`](secrets.md); generates the org keypair on first call) |
