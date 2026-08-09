# roadmap

konfig aims to cover the remote-execution and configuration-management workflows teams rely on day to day, and be fast doing it. three pillars, in order:

1. **fleet control**: remote execution, events/reactors, orchestration, states, file server. the configuration-management core.
2. **reach**: agentless ssh mode, encrypted secrets, a CLI-first workflow.
3. **quick**: every fleet operation is parallel by construction (NATS fan-out, no ssh loop), no-op converges are near-free, and speed is a measured, CI-enforced number: not a slogan.

## done

- [x] working compose stack (controlplane, agent, nats, postgres): `make up` works on a fresh clone
- [x] hardened message handling: malformed messages are dropped, not panics; agents flip offline after missed heartbeats
- [x] postgres persistence behind a `Storage` interface (in-memory kept for dev/tests)
- [x] declarative `file` resource with idempotent check-then-apply on the agent
- [x] config format: HCL (bake-style blocks), evaluated natively: facts, values, and module params are exposed as HCL variables (`${hostname}`)
- [x] fact-based targeting via **profiles**: org-scoped config documents with a **selector** (requirements over agent facts: `equals`/`not_equals`/`matches`/`in`/`exists`) matched at converge time; per-agent apply layered on top as an override. Agents enrol into an org with its agent token.
- [x] **state requisites**: `require`/`watch`/`onchanges` between resources; converge dispatches one ordered state run per agent, the agent topo-sorts and propagates change (a watch restarts a service).
- [x] **value**: org-scoped data targeted by selector, merged and exposed to config documents as `value.<key>`.
- [x] **dry-run**: `test` state runs report what would change without writing; per-agent and per-profile (fleet preview).
- [x] **modules**: reusable parameterised config bundles profiles include with args, rendered with a `params.<name>` map.

## next

### 1. desired state + reconciliation
- [x] store parsed resources per agent in postgres (`desired_state` table)
- [x] re-issue desired state when an agent reconnects (agent ID defaults to hostname, so identity survives restarts)
- [x] periodic drift check: desired state re-applied every 5 minutes, reports changed/unchanged
- [x] `GET /agents/{id}/state` to inspect an agent's desired state

### 2. auth
- [x] NATS token auth in the compose setup (`NATS_TOKEN`)
- [x] controlplane verifies a shared secret on agent register + heartbeat (`AGENT_TOKEN`); empty disables the check
- note: agents execute arbitrary shell as root; treat the token as a fence, not a sandbox

### 3. template variables (facts)
- [x] agents report facts (hostname, os, arch) with registration/heartbeat
- [x] facts become HCL variables (`${hostname}`)
- [x] operator-supplied vars in the apply request (`?vars=<json>`, value-style; overlaid on facts)

### 4. github auth + org/teams/users (ported from kontrolplane)
- [x] github oauth flow (login redirect, callback, CSRF state cookie), HS256 JWT in the `Authorization` cookie
- [x] JWT auth middleware guarding all API routes; auth active only in postgres mode (`make run-controlplane`/memory stays open)
- [x] users, organisations, teams, team_members, invitations tables; first login provisions a personal org + default team (owner)
- [x] `/user`, `/organisation/members`, `/teams`, `/invitations` API: role guards (owner/admin managers), last-owner protection, org-scoped queries
- [x] agents linked to teams (`agent_teams`), `GET`/`PUT /agents/{id}/teams`
- note: operator supplies `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` to enable GitHub login (see `.env.example`); basic auth (`BASIC_AUTH_USER`/`BASIC_AUTH_PASSWORD`) covers CLI and dev login without it

### 5. more resource types
- [x] `package` (present/absent): detects apk/apt/dnf/yum, idempotent check-then-apply
- [x] `service` (running/stopped): detects systemctl/rc-service/service
- [x] `owner`/`group` on the `file` resource (chown, part of the drift check)
- [x] desired state generalised to `{files, packages, services}`, all reconciled + drift-checked

### 6. web client
- [x] React client (ported from kontrolplane): dashboard, agent list, agent detail with tasks/state/apply tabs
- [x] delete/deregister agents from the UI (`DELETE /agents/{id}`, cascades tasks + desired state)
- [x] login page + route guard, org/teams/users access pages, account page, invite-accept
- [x] agent run tab (shell), settings tab (team assignment + deregister), task-detail dialog

### 7. operational hardening (as it earns its place)
- [x] NATS JetStream backs the events stream for replay (phase 10); durable per-agent task delivery is deliberately left to reconnect re-dispatch (see phase 10 for the rationale)
- [x] task start ack: tasks are created `pending` (dispatched); the agent acks pickup, flipping them to `running`; the timeout sweep fails both
- [x] task timeouts: running tasks older than 5 min are swept to `failed` (no result from agent)
- [x] CI: GitHub Actions: backend build/vet/test/gofmt, client typecheck/build/lint, compose e2e smoke (health + auth boundary + client up)
- [x] `GET /agents/{id}/tasks` task history endpoint (+ `GET /agents/{id}`, CORS for the client)

## phase 1: fleet remote execution

today one-off commands go to a single agent by id. the daily driver is one command against a whole fleet (`konfig run --fact role=web command '...'`) with results streaming back.

- [x] targeted execution: `POST /run` with a selector (same requirements language as profiles) + a function; controlplane fans out over NATS to every matching online agent, org-scoped when auth is on
- [x] execution functions: `ping`, `command`, `package`, `converge` (re-apply desired state now); names match the UI vocabulary; each maps onto the agent's existing task types, no new plumbing
- [x] more functions: `service` (reuses the agent's `service` verb) and `file` read (new `file_read` verb: read-only content fetch across the fleet)
- [x] a **job** aggregates the fan-out: job id, per-agent results derived from the tasks, completion summary (`returned`/`total`/`complete`); `GET /jobs`, `GET /jobs/{id}`
- [x] streaming results: `GET /jobs/{id}/stream` (SSE): a `result` event per agent as it returns, then a `done` event with the full report. Polls storage, no controlplane-internal pub/sub
- [x] batch execution: `batch: 10%` or `batch: 5`: rolling fan-out that dispatches a wave, waits for it to return, then the next
- [x] timeouts + partial results: a job fixes its target count at dispatch, so it completes with `returned/total`; offline agents get a failed "agent offline" task up front, so the job never waits on an agent that will never answer

## phase 2: CLI (the API is curl-first; the CLI makes it ergonomic)

- [x] `konfig` binary (`cmd/konfig`, stdlib `flag` + `net/http`, no new deps) talking to the controlplane API; endpoint/token from `--flags`, `KONFIG_*` env, or `~/.config/konfig/config.json`. Auth is the JWT sent as the `Authorization` cookie, so no controlplane changes were needed
- [x] `konfig run --fact role=web package traefik`: targeted execution; `--fact key=value` (repeatable, ANDs; glob → matches, else equals), `-batch`, and live results streamed from the job's SSE endpoint
- [x] `konfig apply -f config.hcl --agent <id>` / `--profile <name>`: push state (profile resolved by name, converged now)
- [x] `konfig state <agent>`, `konfig agents`, `konfig jobs [id]`: inspect
- [x] `konfig test --agent <id> | --profile <name>`: dry-run; polls the task and prints the agent's per-resource "would change" report, with a unified diff for a `file` whose body differs
- [x] shell completion (`konfig completion bash`) + `-o json` on every command

## phase 3: more state modules (breadth = adoption)

each idempotent check-then-apply like the existing three; ordered by how often they appear in real config trees:

- [x] `cmd` resource with `creates` / `unless` / `onlyif` guards: the escape hatch that makes everything else optional
- [x] `user` + `group` (present/absent, uid/gid, shell, home, authorized keys)
- [x] `cron` (managed crontab entries, keyed by name)
- [x] `file` growth: `ensure = "directory" | "symlink" | "absent"`, `recurse` for directories (`source` from the file server still waits on phase 4)
- [x] `git` (clone/checkout a repo to a path at a rev): code deploys
- [x] `archive` (fetch + extract tarball, sha256-verified, zip-slip guarded)
- [x] `sysctl`, `mount`, `kernel_module`: one "read current / write desired" pattern each (runtime state only; no sysctl.d/fstab persistence yet)
- [x] `line_in_file` / `block_in_file`: manage a line or a marked block inside an existing file, idempotent in place

## phase 4: file server + git source (stop inlining file content)

- [x] controlplane file store: org-scoped, sha256-hashed artifacts (`PUT`/`GET`/`DELETE /files/{name}`, `GET /files` to list); `file` resources reference `source = "konfig://motd"`, resolved in `dispatchStateRun` before the state goes out over NATS. auth-mode only (like profiles/values); unresolvable sources are dropped, not applied empty. exposed in the CLI (`konfig files`) and the web client (files page)
- [x] agent-side cache by hash: a static source is dispatched as a hash reference (`source_hash`), not inlined content; the agent fetches it from the controlplane **over NATS request/reply** (`artifacts.get` subject, org-agent-token auth in the request payload) and caches it under `~/.cache/konfig/artifacts`, verifying sha256. one transport, no extra port or agent→controlplane HTTP reachability requirement (like Salt's file server over its minion connection). an unchanged converge is a cache hit and transfers nothing (quick pillar). ponytail: content rides NATS, bounded by `max_payload` (1 MB); JetStream Object Store is the upgrade path if multi-MB artifacts ever appear
- [x] **git source**: an org points at a git repo (`PUT /git-source`, `POST /git-source/sync`); a 2-minute poll loop shallow-clones it and syncs the repo's `files/` directory into the file store, keyed by relative path. CLI (`konfig git-source`) + web client. ponytail: additive (removed files aren't pruned), poll only (no webhook)
- [x] **git-authoritative config (whole-repo manifest)**: a `konfig.hcl` manifest at the repo root declares profiles/values/modules as HCL blocks (`config.ParseManifest`, reusing the existing `hclsimple` decode; each `document = "path"` is a repo file). On sync the controlplane reconciles the org to match — create/update/**delete** — so git is the single source of truth. **Imperative create/update/delete for profiles/values/modules was removed** from the API, CLI, and web UI (they are read-only now); this collapses four parallel config-authoring paths into one. Parse-before-delete: a broken manifest records an error and leaves config untouched; a missing manifest is files-only (backward compatible). Example repo: [kontrolplane/konfig-state](https://github.com/kontrolplane/konfig-state). ponytail: post-sync converge is left to the 5-minute drift check (no auto-converge yet)
- [x] per-host values live in the HCL document now that config is HCL-native (`content = "...${hostname}..."`), so sourced files are served **verbatim** (content-addressed and cacheable) rather than rendered server-side. (An earlier `template = true` Jinja-rendered source was dropped with the move to HCL.)

## phase 5: events, beacons, reactors

- [x] event bus made first-class: agent lifecycle (registered/online/offline/deregistered), job returns, and state-run results published on `events.<org>.<category>.<name>` NATS subjects; `konfig events` tails them over SSE (`GET /events/stream`), and a live events page in the web client. best-effort, live-only (no replay); JetStream is the upgrade path
- [x] **beacons**: agent-side watchers config'd via the desired-state channel (a `beacon` HCL block): `file` changed, `service` down/up, `disk` above threshold, plus an automatic `agent_booted`. edge-triggered (baseline-then-transition), per-beacon poll interval; the agent reports them to the controlplane, which republishes them org-scoped
- [x] **reactors**: org-scoped controlplane rules mapping an event pattern (`category`/`event`, wildcards) → an action (`converge` the agent, `run` a function, call a `webhook`). CRUD via API, `konfig reactors`, and the web client; converge/run debounced per reactor+agent as a runaway-loop backstop
- [x] the flagship demonstration (`demonstration/`, `docs/demonstration.md`): beacon sees traefik die → reactor re-converges → service restarted, all hands-free, measured ~60 ms to 1.2 s, bounded by the 1 s beacon poll

## phase 6: orchestration (multi-agent ordered workflows)

- [x] orchestration runs: an org-scoped ordered document of steps (selector + function + args + batch), `require` between steps and per-step `continue_on_failure`; each step fans out as a job (reusing `prepareJob`) and the engine waits for it before the next. `GET`/`POST /orchestrations`, `POST /orchestrations/{id}/run`, `/orchestration-runs`; `konfig orchestrations {list,add,run,runs,rm}`
- [x] cross-host ordering: sequential steps with per-step selectors and batching ("migrate `role:db`, then rolling-restart `role:web` at 25%"); verified end to end
- [x] step gates: a step is skipped when a step it requires did not succeed; the run fails fast on the first failed step unless it is `continue_on_failure`
- [x] scheduled runs: a `schedule` fires a `run` (function `converge` = state apply) or an `orchestration` on a standard 5-field cron (in-tree parser in `pkg/cron`, no deps). 30s sweep, deduped per minute via `last_run_at` (restart-safe). `/schedules` CRUD; `konfig schedules {list,add,rm}`

## phase 7: secrets (sealed in git)

secrets follow the same thesis as everything else: committed to the config repo, PR-reviewed, sealed. sealed values ride the same manifest path as any other value block. before this, the example repo worked around the gap with an out-of-band environment file the systemd unit loads.

- [x] **org keypair**: generated per organisation on first use (`GET /organisation/sealing-key`); the private key at rest is encrypted with a controlplane master key (`KONFIG_MASTER_KEY`, base64 32 bytes; unset disables secrets). NaCl anonymous box for sealing, secretbox for the key at rest (`pkg/secrets`), stored in `org_keys` via migration `0003_org_keys.sql`
- [x] `konfig seal`: encrypts a secret to the org public key and prints an `ENC[...]` string that lives inside a `value` block in `konfig.hcl`: secrets are committed sealed and reviewed like any other change
- [x] **render-time decryption only**: the controlplane opens `ENC[...]` values only while building an agent's dispatched state (`reveal=true`); the state API and web client render the sealed marker (`reveal=false`), so plaintext never leaves in a returned document. opening fails closed (leaves ciphertext, logs) so a misconfiguration is visible, never a wrong or empty secret
- [x] **redaction**: plaintext revealed to an agent is tracked per agent and scrubbed from that agent's task reports before they are stored or emitted as events
- [x] **external lookup hook**: a value can reference a secret the controlplane resolves at render time instead of sealing it: `env://NAME` from its environment, `file://PATH` from its filesystem (for bridging to systemd credentials, a mounted secret, or a Vault agent). resolved on the same reveal path as sealed values (dispatch only, redacted from reports, fails closed on a missing source). dedicated vault/SSM backends still wait for demand
- note: an operator with run rights can still read rendered files via `file_read`; the token remains a fence, not a sandbox

## phase 8: agentless ssh mode

- [x] **ssh inventory**: `ssh_host` blocks in `konfig.hcl` (address, user, port, facts), reconciled by name like every other object and read-only over the API (`GET /ssh-hosts`, `konfig ssh-hosts`). facts are operator-declared for now, so the same selectors/profiles/values that target agents target these hosts too: one config tree. table via migration `0002_ssh_hosts.sql`
- [x] **ssh remote execution**: the controlplane's SSH executor (`pkg/sshexec`, `golang.org/x/crypto/ssh`, key auth + known_hosts verification, fail-closed when unconfigured via `KONFIG_SSH_KEY`/`KONFIG_SSH_KNOWN_HOSTS`) runs `ping` and `command` on matching inventory hosts. results record as tasks (`ssh:<name>`) under the same job, so a `konfig run` fans out across agents and agentless hosts in one report. live SSH was not exercised in the build environment; the transport is unit-tested (config, fail-closed, key errors) and the fan-out integration is covered
- [x] **ssh converge**: `converge` runs over ssh by copying the agent binary to the host (`KONFIG_APPLIER_BINARY`, baked into the controlplane image; cached by content hash so a repeat converge does not resend it) and running it as a one-shot applier (`konfig-agent apply <state>`), so `package`/`service`/`file`/`converge` apply agentlessly with the exact resource logic an agent runs, no separate applier codebase. the controlplane gathers the host's facts (`konfig-agent facts`) to refine targeting, renders the host's desired state through the same profiles/values path, and inlines `konfig://` sources (no file store on the host). single connection per converge (`sshexec.Client`), fails closed when the applier is not configured. verified end to end against a real sshd (`pkg/sshexec` gated integration test)
- note: the applier is the agent binary in one-shot mode, so sealed secrets (phase 7) and everything the converge engine gains land here for free. converge over ssh currently fires on an explicit `konfig run ... converge`; wiring it into the drift check and converge-on-sync is a small follow-up

## phase 9: complete the GitOps loop

the thesis is that a merged PR is the only write path; this phase removes every remaining exception.

- [x] **git-synced reactors and schedules**: `reactor` and `schedule` blocks in `konfig.hcl`, reconciled by name like profiles (parse-before-delete, no-op detection, the `reconcileManifest` pattern); imperative add/rm removed from the CLI, API, and web client (list stays). schedules infer their kind: `function` (a run against `requirement` blocks) or `orchestration` (by manifest name, resolved to an id at reconcile). the manifest parser validates reactor actions, cron expressions, schedule references, step requires, and duplicate names, so a bad manifest fails the sync before any write. [konfig-state](https://github.com/kontrolplane/konfig-state)'s `reference/` directory folded into the manifest
- [x] **git-synced orchestrations**: `orchestration` blocks with nested `step` blocks (the `types.Step` shape, selectors as `requirement` blocks); `konfig orchestrations run` remains the trigger. every org-scoped object is now declared in git
- [x] **webhook sync**: `POST /git-source/webhook/{secret}`: a public capability URL (the secret is generated by `PUT /git-source` and shown by `konfig git-source`), so a forge push syncs in seconds; the 2-minute poll stays as fallback. syncs are serialised per org so a webhook cannot interleave with the poll loop
- [x] **converge on sync**: a sync that changed anything (detected against the stored state, so identical re-syncs are no-ops) dispatches a partial converge to the org's online agents; agents whose effective state did not change receive nothing. `CONVERGE_ON_SYNC=false` falls back to the drift check
- [x] **authoritative `files/`**: new/changed artifacts uploaded by hash compare, artifacts the repo no longer carries pruned, with the same parse-before-delete safety: remove it from git and it is gone
- [x] `konfig validate -d <dir>`: parses the manifest and every document locally (placeholder variables collected from the documents themselves via `config.CollectVariables`), checks include references, duplicate names, and `konfig://` sources against `files/`; no controlplane needed: the CI check for config-repo pull requests
- [x] **unified diff in dry-run**: `konfig test` shows a per-file content diff (the agent's dry-run pass emits a unified diff for a `file` whose body differs; `cmd/agent/diff.go`, common-prefix/suffix with bounded context, no deps). enables a documented GitHub Action for config-repo PRs: validate, dry-run, comment the diff

## phase 10: production operations

- [x] **events stream with replay**: when the NATS server has JetStream (compose runs it with `-js`), events are captured in a bounded `EVENTS` stream and a consumer can replay recent history with `?history=N` on `/events/stream` before tailing live; the web events page opens with context, the CLI stays live-only, and without JetStream it degrades to live-only (the previous behaviour). memory-backed and bounded (`pkg/messagebus`), verified against a JetStream NATS
- [ ] **durable per-agent task delivery**: deliberately not done. offline agents already catch up through the reconnect re-dispatch (an agent that returns is re-sent its current desired state via `dispatchFast`), so converging to current state is covered without moving the task path onto durable JetStream consumers, the riskiest change to the core transport, which would also make an interactive `konfig run ... command` to an offline host queue and fire later instead of reporting it offline. revisit only if a use case needs exactly-once historical task delivery that reconnect re-dispatch cannot provide
- [x] **schema migrations**: numbered `pkg/storage/migrations/*.sql` applied in order, each in a transaction, recorded in `schema_migrations`; `storage.Migrate` runs on startup. the old `schema.sql` became `0001_init.sql` (idempotent, so existing databases baseline cleanly) and the ssh-hosts table is the first real second migration (`0002`)
- [x] **retention**: `RETENTION_DAYS` (>0) prunes tasks, jobs, and orchestration runs older than that on an hourly sweep (`queries.PruneOldRecords`), postgres mode only; 0 keeps everything
- [x] `/metrics` (prometheus) on the controlplane: a public text-exposition endpoint (`konfig_up`, `konfig_agents{status}`), no client-library dependency. converge/fan-out latency histograms are the next metrics to add
- [x] **partial-converge tracking survives restart**: the last source-resolved dispatched state is persisted per agent (`dispatched_state`, migration `0004`) and reloaded on startup, so a config-change converge after a controlplane restart still sends only the changed requisite closure instead of a full state to the whole fleet. best-effort writes never block a dispatch; memory mode stays full-once-after-restart
- [x] **agent upgrade story**: documented in [deployment.md](docs/deployment.md#upgrading-the-agent). the agent upgrades through a converge like everything else: a `file` resource installs the new binary from the file store (pinned by content hash, so an unchanged binary is a no-op), a `cmd` restarts the service out of band with `systemd-run` so the triggering converge reports before systemd stops the agent, and an orchestration with a batch rolls it tier by tier. no separate push tool
- [x] **agent footprint published**: a ~6.5 MB static binary (`CGO_ENABLED=0`, `-ldflags="-s -w"`), ~10 MB idle resident, exactly one outbound NATS connection and no listening port (verified against the NATS monitor and `/proc`). published in the README
- [x] HA stance documented (see [deployment.md](docs/deployment.md#high-availability)): a single controlplane; after JetStream, postgres is the only stateful piece
- note: JetStream (durable delivery + event replay) is the last phase-10 item; it needs a JetStream-enabled NATS server and reworks the message bus from core NATS pub/sub to durable streams, so it is the largest single piece of work left in the roadmap

## quick: the standing performance pillar (applies to every phase)

- [x] benchmark harness: `cmd/benchmark` (`make benchmark`): N simulated agents in one process against an ephemeral real controlplane + NATS, measuring fan-out first-result/completion latency and converge round-trip; numbers in the README, CI runs it with `-max-first`/`-max-complete` thresholds so regressions fail. no-op converge *cost* (agent-side check pass vs fast-path skip) is measured directly on the real agent code by `go test ./cmd/agent -bench NoOpConverge`
- [x] no-op converge is near-free: the agent hashes the desired state it receives and, on a `fast` re-dispatch (reconnect/heartbeat) of the exact state it last converged clean, skips the check pass, ~40× cheaper on the benchmark (~800 µs → ~20 µs for 20 files). facts are already rendered into the dispatched state, so the state hash subsumes them. the drift check, reactors, and explicit operator converges are never `fast`, so out-of-band drift is still caught
- [x] partial converge: the controlplane remembers the last (source-resolved) desired state dispatched to each agent, and on a config-change converge (a manual apply, a profile converge) diffs it against the freshly-computed state and sends only the changed resources plus their **requisite closure**: the whole require/watch/onchanges-connected component of any change, so ordering and change propagation (a watch restarting its service) stay intact. verified end to end: editing one file in a two-file config re-dispatches only that file. diffing runs on the source-resolved state, so a changed `konfig://` artifact (same `file` block, new content) is still seen. drift checks, reactors, and reconnects are never partial (they send full/fast), so out-of-band drift is still caught. tracking is in-memory; after a controlplane restart the next converge sends full and repopulates it. `targeting.PartialState`, `dispatchMode`
- [x] first-result latency: streaming returns (phase 1) show the first agent in ~105 ms across 100 agents (job-stream poll lowered 500 ms → 100 ms; the fan-out itself is single-digit ms)
- [x] fan-out at 1000 agents: the harness runs at any `-agents` count (simulated agents now heartbeat so the fleet stays online for a longer run); at 1000 agents the first result arrives in ~20 ms and the job completes in ~130 ms, roughly 20 ms over the 100-agent numbers. published in the README
- [x] agent footprint measured (stays tiny: ~6.5 MB static binary, ~10 MB idle resident, one NATS connection, no listening port); numbers in the README

## sequencing

phases 1 to 10 are built, in the order **9** (complete the GitOps loop), **7** (secrets sealed in git), **10** (production operations), **8** (agentless ssh converge): reach expanded after depth, and each landed with its benchmark. what remains is intentionally deferred, not sequenced work: durable per-agent task delivery (reconnect re-dispatch covers it, see phase 10), dedicated secret backends beyond `env://`/`file://` (phase 7), and the `ssh converge` wiring into the drift check and converge-on-sync (phase 8). quick is not a phase; it applies to every one.

## the 1.0 gate

1.0 is a promise, not a feature:

- config format stability: the manifest and resource HCL are versioned and additive-only until 2.0
- [x] migrations exist and an n-1 → n upgrade is tested in CI: numbered migrations with a version table (`pkg/storage`), and `TestMigrateUpgradeFromPrevious` brings a database to n-1, seeds a row, applies n on top, and asserts the data survives. CI runs it against a postgres service
- [x] phases 9 and 7 complete: the GitOps loop closed, secrets sealed in git
- [x] published numbers: fan-out at 100 and 1000 agents, no-op converge cost, agent footprint (all in the README)
- getting started converges [konfig-state](https://github.com/kontrolplane/konfig-state) end to end on real hosts

## deliberately skipped (until demand)

RBAC beyond org roles, HA controlplane, state-module *source* compatibility with other tools (we match concepts, not their YAML), windows agents, multiple git sources per org (repo-per-team splits until demand), a plugin system (in-tree resources until a third party actually asks)
