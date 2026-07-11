# HTTP API reference

The controlplane exposes a JSON HTTP API. It is the single backend for both the CLI and the web UI; both talk to the same routes described here.

Auth works like this. Sign-in issues a JWT, stored in the `Authorization` cookie. In postgres mode authentication is active, so every route except the ones marked **public** needs that cookie. Routes marked **org-scoped** act only on the caller's organisation. In in-memory/no-auth mode authentication is off and every route is open. See [Deployment](deployment.md).

Default port `10720` (compose): adjust to your `PORT`.

## Health & auth

Liveness check and the GitHub OAuth sign-in flow.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/health` | Liveness. **Public.** |
| `GET` | `/authentication/github` | Start GitHub OAuth. **Public.** |
| `GET` | `/authentication/github/callback` | OAuth callback. **Public.** |
| `POST` | `/authentication/logout` | Clear the session. **Public.** |

## Agents & tasks

Inspect registered agents and run one-off tasks against them.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/agents` | List agents |
| `GET` | `/agents/{id}` | Agent detail |
| `DELETE` | `/agents/{id}` | Deregister (cascades tasks + state) |
| `GET` | `/agents/{id}/tasks` | Task history |
| `POST` | `/agents/{id}/tasks` | Dispatch a one-off task (`shell`) |
| `POST` | `/agents/{id}/apply` | Apply an HCL config document (raw body) |
| `POST` | `/agents/{id}/test` | Dry-run the agent's desired state |
| `GET` | `/agents/{id}/state` | Effective desired state + `sources` (per-resource origin: manual/profile/module) |
| `GET` | `/agents/{id}/profiles` | Profiles currently matching |
| `GET`/`PUT` | `/agents/{id}/teams` | Team assignment |
| `GET` | `/tasks/{id}` | Task status/result |

## Fleet execution

Run a function across many agents at once and read back the results.

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/run` | Targeted execution: selector + function, fans out over NATS |
| `GET` | `/jobs` | List jobs |
| `GET` | `/jobs/{id}` | Job with per-agent results |
| `GET` | `/jobs/{id}/stream` | Server-sent events: a `result` per agent, then `done` |

## Events

Live stream of fleet activity.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/events/stream` | Server-sent events: a live tail of fleet [events](events.md), scoped to the caller's org (whole fleet when auth is off) |

## Reactors (org-scoped)

Event→action rules. See [Reactors](events.md#reactors).

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/reactors` | List reactors |
| `POST` | `/reactors` | Create a reactor (manager-only) |
| `GET` | `/reactors/{id}` | One reactor |
| `PATCH` | `/reactors/{id}` | Update a reactor (manager-only) |
| `DELETE` | `/reactors/{id}` | Delete a reactor (manager-only) |

## Orchestration (org-scoped)

Ordered multi-agent workflows and their runs. See [Orchestration](orchestration.md).

| Method | Path | Notes |
|--------|------|-------|
| `GET`/`POST` | `/orchestrations` | List / create orchestrations |
| `GET`/`PATCH`/`DELETE` | `/orchestrations/{id}` | One orchestration |
| `POST` | `/orchestrations/{id}/run` | Start a run (returns the run; steps execute in the background) |
| `GET` | `/orchestration-runs` | List runs |
| `GET` | `/orchestration-runs/{id}` | One run, with per-step results |

## Schedules (org-scoped)

Cron-triggered runs and orchestrations. See [Scheduling](orchestration.md#scheduling).

| Method | Path | Notes |
|--------|------|-------|
| `GET`/`POST` | `/schedules` | List / create schedules |
| `GET`/`PATCH`/`DELETE` | `/schedules/{id}` | One schedule |

## Configuration (org-scoped)

Profiles, values, and modules that define desired agent state.

| Method | Path | Resource |
|--------|------|----------|
| `GET`/`POST` | `/profiles` | [Profiles](profiles-values-modules.md) |
| `GET`/`PATCH`/`DELETE` | `/profiles/{id}` | |
| `GET` | `/profiles/{id}/agents` | Agents the profile currently matches |
| `POST` | `/profiles/{id}/converge` | Converge matching agents now |
| `POST` | `/profiles/{id}/test` | Dry-run on matching agents |
| `GET`/`POST` | `/values` | Values |
| `GET`/`PATCH`/`DELETE` | `/values/{id}` | |
| `GET` | `/values/{id}/agents` | Agents the value currently matches |
| `GET`/`POST` | `/modules` | Modules |
| `GET`/`PATCH`/`DELETE` | `/modules/{id}` | |

## File store & git source (org-scoped)

Store artifacts and point the org at a git source.

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/files` | List artifacts (metadata) |
| `PUT` | `/files/{name}` | Upload/replace (raw body) |
| `GET` | `/files/{name}` | Download content |
| `DELETE` | `/files/{name}` | Remove |
| `GET`/`PUT`/`DELETE` | `/git-source` | Configure the org git source |
| `POST` | `/git-source/sync` | Trigger a sync now |

Agents fetch `konfig://` content over NATS (`artifacts.get` request/reply), not HTTP: see [File store](file-store.md).

## Organisation, teams & users (org-scoped)

Manage the caller's account, org members, teams, invitations, and agent tokens.

| Method | Path |
|--------|------|
| `GET`/`PATCH` | `/user` |
| `GET` | `/organisation/members` |
| `PATCH`/`DELETE` | `/organisation/members/{user_id}` |
| `GET`/`POST` | `/teams`, `/teams/{team_id}/members` |
| `GET` | `/teams/{team_id}/agents` |
| `PATCH`/`DELETE` | `/teams/{team_id}` |
| `GET`/`POST` | `/invitations` |
| `GET`/`POST` | `/organisation/agent-token` |
