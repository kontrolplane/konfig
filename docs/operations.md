# operating konfig

this is the day-two document: what a konfig deployment needs after the first
one works. the [README](../README.md) covers getting a fleet running; this
covers upgrading it, backing it up, rotating its secrets, rolling it back
when an upgrade was wrong, scripting against it, sizing it, and recovering it.

everything here is derived from the code as it stands. where konfig has no
answer yet, this says so rather than implying one.

- [upgrade ordering](#upgrade-ordering)
- [upgrading the controlplane](#upgrading-the-controlplane)
- [upgrading agents](#upgrading-agents)
- [rolling an upgrade across a fleet](#rolling-an-upgrade-across-a-fleet)
- [backups](#backups)
- [rotating secrets](#rotating-secrets)
- [rollback](#rollback)
- [schedules and the controlplane's clock](#schedules-and-the-controlplanes-clock)
- [scripting konfig](#scripting-konfig)
- [capacity](#capacity)
- [disaster recovery](#disaster-recovery)

---

## upgrade ordering

**always the controlplane first, then agents.** the compatibility surface is
asymmetric on purpose, and the asymmetry only runs one way.

### old agent, new controlplane: supported

this is the state a rolling upgrade is *in*, and the code is written for it.

- an older agent sends no `facts_sender` field and always sends its full fact
  map. the controlplane's heartbeat handler requires that field to be present
  before it takes the fingerprint-only path, so an old agent falls through to
  the full path unchanged (`internal/controlplane/main.go`, `handleHeartbeat`).
- an enum value the controlplane has never heard of - a verdict from a newer
  agent - is relayed as itself rather than collapsed into one it can name.
  `pkg/types/wire_test.go` gates this (`TestAnUnknownEnumValueSurvivesTheRoundTrip`),
  and the reason given there is exactly this case: "an agent can be newer than
  the controlplane it reports to - that is the ordinary state of a fleet
  mid-upgrade."
- `EnrolReply.Terminal` is polarised so that `false` means "keep trying". a
  controlplane too old to set the field replies with the zero value, and a new
  agent retries rather than giving up (`pkg/types/enrolment.go`).

the one cost: **an old agent silently ignores resource kinds it does not
know.** `encoding/json` drops unknown fields, so a `systemd_unit` block
dispatched to an agent built before that resource existed is not applied, not
reported, and not counted as a failure. the converge reports green. so the
ordering has a third step: controlplane, then agents, and only then start using
a resource kind the old agents did not have.

### new agent, old controlplane: do not do this

a new agent sends `facts_hash` + `facts_sender` and omits its fact map on the
eleven beats in twelve where nothing changed. a controlplane that predates the
fingerprint protocol does not know to look at those fields. it takes the full
path with an empty fact map, and the agent upsert writes
`facts = EXCLUDED.facts` with no `COALESCE` - deliberately, and documented as a
judgement call in `internal/storage/postgres.go`. the consequences, per host:

- **every agent's facts are blanked in the database** on eleven beats in
  twelve, and restored only by the full beat every two minutes. fact-based
  targeting is the entire inventory model, so for most of that window hosts stop
  matching their profiles, stop matching `--fact` selectors, and render no
  profile layers at all.
- **two converges are dispatched every two minutes**, one on the beat that
  blanks the row and one on the beat that restores it, because
  `factsEqual(existing, facts)` is false each time the row flips between full
  and empty.

this is fleet-wide and it is not self-correcting while the versions are
inverted. it is the reason the ordering is not a preference.

### config-format ordering

the configuration format only ever gains things - `pkg/config/schema_test.go`
fails a change that removes or renames a block, a field, or that makes a field
required. so a config repo written for an older konfig always parses on a newer
one.

the reverse is a hard failure, not a degradation: the HCL decode has no
`,remain` catch-all anywhere in `pkg/config`, so a block an older controlplane
does not know is a parse error that fails the **whole file**. where that file
is decides the blast radius:

- in `konfig.hcl`, the manifest, it fails the git sync. nothing from that
  commit is applied and the organisation stays on what it last synced.
- in a profile or module document, the sync succeeds (documents are stored as
  text) and the parse fails at render time instead. every host the profile
  targets is converged without any of that profile's resources, and the
  controlplane logs `profile failed to render for agent` per host.

if a config repo starts using a block added in the version you are about to
run, that version is now a floor for the controlplane.

### summary

| controlplane | agents | safe? |
|---|---|---|
| new | new | yes |
| new | old | yes - this is the designed mid-upgrade state |
| old | old | yes |
| **old** | **new** | **no** - facts blanked fleet-wide, two converges per host every two minutes |

and independently of the two binaries:

| config repo uses a block added in | controlplane | safe? |
|---|---|---|
| this version or earlier | this version | yes |
| a **later** version | this version | **no** - in `konfig.hcl` the git sync fails; in a profile or module the profile renders nothing |

| config repo uses a resource kind added in | agents | safe? |
|---|---|---|
| this version or earlier | this version | yes |
| this version | **older** | **no** - silently not applied, converge reports green |

---

## upgrading the controlplane

the controlplane owns its schema. `storage.NewPostgres` runs `Migrate` on every
boot (`internal/storage/migrate.go`), embedded via `go:embed`, tracked in
`schema_migrations` keyed on the full filename. there is no separate migrate
step and no way to opt out. a migration failure is fatal: the process logs
`failed to connect to postgres` with the migration's error and exits 1.

a second controlplane starting at the same time is handled: the runner takes
`pg_advisory_lock(8253001)` on a dedicated connection for the duration, and the
loser waits rather than failing. this is why `DATABASE_MAX_CONNS` has a floor of
2 (a pool of one deadlocks on itself); a lower value is ignored with a warning
and the default of 25 is used.

what to know before you press the button:

- **migrations run with `statement_timeout`, `lock_timeout` and
  `idle_in_transaction_session_timeout` all set to 0.** nothing will time a
  migration out. `0022_timestamptz_remainder.sql` rewrites thirty-two
  `created_at`/`updated_at` columns across the declarative tables in one
  transaction, and there is no `CREATE INDEX CONCURRENTLY` anywhere, so index
  builds on `tasks` and `audit_log` take blocking locks. on a large fleet, boot can take a while and
  the old controlplane must already be stopped.
- **the drain budget is 8 seconds per stage, not per stop.** `shutdownGrace`
  was chosen to sit under docker's 10-second default stop timeout. on SIGTERM
  the controlplane drains, in order, in-flight HTTP requests, its inbound NATS
  subscriptions, the ingest queue and the event queue, then cancels whatever is
  still running. the HTTP, subscription and event stages each get their own 8
  seconds and the ingest queue is waited on without a bound, so a busy
  controlplane can outlast docker's 10 seconds and be killed mid-drain.
- **do not restart during a batched rollout or an orchestration run.** the
  goroutine driving the waves is in-process and there is no resume. remaining
  waves are never dispatched, and an orchestration run's row stays
  `status = 'running'` forever - nothing sweeps it on boot.
- **job cancellation is in-memory** (`cp.cancelled`). only the process walking
  a job's waves can stop it, so with replicas, a `konfig jobs cancel` that lands
  on a replica other than the one driving the rollout answers `cancelling` and
  stops nothing.

after the restart, the first converge to each host is *not* a full state push:
the partial-converge baseline is persisted in `dispatched_state` and reloaded on
boot. agents whose fingerprint the controlplane cannot place are asked for their
facts directly rather than waiting out the two-minute resend window.

### replicas

more than one controlplane is supported. the four NATS subscriptions that do
work (ingest, artifacts, enrolment, and the reactor engine's event feed) use the
`controlplane` queue group, so each message is handled by one replica rather
than by all of them, and schedules claim their run with a conditional `UPDATE`
on `last_run_at`. the live event stream that the console and `konfig events`
tail is the deliberate exception: every replica sees every event, because every
connected client must.

two loops are **not** coordinated and will double-fire:

- the **drift sweep** - each replica sweeps every online agent every
  `DRIFT_INTERVAL`, so N replicas means N times the converge dispatches.
- the **git sync watcher** - each replica clones and reconciles every org's
  source every two minutes.

neither corrupts anything (the unique constraints added in
`0025_profile_value_name_unique.sql` make the loser of a racing reconcile error
rather than duplicate), but both multiply load. size the database pool
accordingly: the default is 25 connections *per controlplane* against a stock
Postgres limit of 100, so set `DATABASE_MAX_CONNS` to keep replicas × pool
under the server's `max_connections`.

---

## upgrading agents

the documented path is a converge:

```hcl
package "konfig-agent" {
  version = "1.3.0"
  ensure  = "present"
}
```

pin the version. an unpinned `package` is satisfied by being installed at all,
so it will never upgrade anything.

**spell the version the way the packager does: no leading `v`.** the release
stamps the tag without it (`${GITHUB_REF_NAME#v}`) into the binary, the deb and
the rpm, while the git tag and the GitHub release keep it. so the config repo
wants `version = "1.3.0"` and `install.sh` wants `KONFIG_VERSION=v1.3.0`. get it
the wrong way round and the agent asks the package manager for
`konfig-agent=v1.3.0`, a version no repository carries, so the install fails on
every converge until the spelling is fixed.

konfig's own version check is for the subtler case, where the package manager
accepts the pin but what lands is spelled differently. it fails the resource
rather than reinstalling forever:

```
package "konfig-agent" installed as "...", which does not satisfy the declared
version "...": declare the version the way apt-get spells it
```

**merging that is the rollout.** `CONVERGE_ON_SYNC` defaults to true, and a git
sync that changed anything calls `ConvergeOrganisation`, which walks every agent
in the organisation and converges it - serially, on the git sync goroutine, with
no batching, no health gate and no way to stop it. so the moment the version bump
lands on the tracked branch, every online host in that org starts upgrading its
own agent within two minutes.

if that is not what you want - and for an agent upgrade it is not - see
[rolling an upgrade across a fleet](#rolling-an-upgrade-across-a-fleet) before
you merge.

### what actually happens on the host

1. the agent runs `apt-get install -y konfig-agent=1.3.0` (or the dnf/apk
   spelling) under its command deadline - 15 minutes by default,
   `KONFIG_COMMAND_TIMEOUT` in seconds to change it.
2. the package's postinstall (`packaging/postinstall.sh`) checks
   `systemctl is-active konfig-agent.service` and, only if it is running,
   restarts it. it deliberately does not use `is-enabled`: a host somebody
   drained on purpose stays drained.
3. `systemctl restart` sends SIGTERM to the running agent.

### what happens to the converge in flight

the agent handles SIGTERM rather than dying on it. `Shutdown` in
`internal/agent/main.go`, in order: stops the heartbeat loop, drains inbound
subscriptions (so a task arriving in the shutdown window is rejected with a
reason rather than lost), closes the task queue, then **waits up to
`shutdownGrace` - 30 seconds - for the task already running**, and finally
drains the bus so the result leaves the write buffer.

a converge that finishes inside that window reports normally. one that does not
produces:

```
a task was still running at the shutdown deadline; its result will not be sent
```

and the controlplane's timeout sweep fails the task after `taskTimeout`, five
minutes. that is a reported failure, not a silent one - but it is a *false*
failure if the work actually completed.

**the self-upgrade case is the one to know about.** when the converge in flight
*is* the agent's own package install, the three steps above are circular: dpkg
waits on `systemctl restart`, which waits for the unit to stop, which waits for
the agent's 30-second grace, which waits for dpkg. the deadlock resolves by
timeout: the agent gives up at 30 seconds, logs the line above, and exits. the
package transaction is a child of the agent in the same cgroup, and the shipped
unit (`packaging/konfig-agent.service`) sets neither `TimeoutStopSec` nor
`KillMode`, so whatever is left of it is at the mercy of systemd's defaults once
the main process is gone.

in practice this means:

- an agent self-upgrade **always** costs a ~30 second stall and **never**
  returns a task result. treat a missing result for an agent-upgrade job as
  expected, not as a failure.
- verify the outcome by liveness and version, not by the job report (see the
  recipe below).
- expect stragglers whose package transaction was interrupted.
  `dpkg --configure -a` (or `dnf` equivalent) is the repair, and it is worth a
  pass over the fleet after a rollout rather than a surprise on the next one.
- gate an agent-upgrade wave on `for = "online"`, not `for = "converged"`. the
  converged gate waits for a converge dispatched after the wave, which nothing
  sends during a controlled rollout (see the notes under
  [the recipe](#the-recipe)).

### after an upgrade, every host converges in full once

the agent persists a "this host matches that state" marker
(`/etc/konfig/converged.json`) keyed on its own build string - version, commit,
build date. a marker written by a different build is discarded rather than
trusted, and that is correct: a release that changes what a resource converges
must not skip the converge that applies the new meaning.

so every upgraded host does one full check pass. it is local, with no
controlplane round trip - but it is the same work the drift check does, and an
entire fleet upgraded at once does it simultaneously. this is a second reason to
batch.

### hosts installed with install.sh

`install.sh` writes its own unit into `/etc/systemd/system`, which outranks the
packaged one in `/usr/lib/systemd/system` and still points at
`/usr/local/bin/konfig-agent`. on such a host, installing the package succeeds,
restarts the unit, and runs the **old** binary - silently. the postinstall
prints a warning naming the fix, but during a self-upgrade that output goes
nowhere anyone reads, because the task's result is never sent. the fix:

```sh
systemctl disable --now konfig-agent
rm /etc/systemd/system/konfig-agent.service /usr/local/bin/konfig-agent
systemctl daemon-reload && systemctl enable --now konfig-agent
```

do that conversion before your first package-based upgrade, not during it.

### agent.env after an upgrade

`/etc/konfig/agent.env` is shipped `config|noreplace`, so an upgrade never
overwrites what you edited - and never adds newly documented variables either.
the shipped copy lands beside it as `agent.env.dpkg-dist` or `agent.env.rpmnew`.
diff it after a release; it is where new agent knobs are announced.

### agentless (ssh_host) hosts upgrade themselves

hosts converged over SSH run the applier binary the controlplane pushes to
`/opt/konfig/konfig-agent`, compared by sha against
`/opt/konfig/konfig-agent.sha` on each connection. the applier comes from the
controlplane's `KONFIG_APPLIER_BINARY`, so **agentless hosts follow the
controlplane's version, and they all pick up the new applier on their next
converge, unbatched and ungated.** there is no way to stage that rollout today.

---

## rolling an upgrade across a fleet

### first: the ad-hoc `package` function cannot pin a version

```sh
konfig run --fact env=prod --batch 10% package konfig-agent 1.3.0   # WRONG
```

`konfig run package <name> [ensure]` takes a name and an *ensure* - `present` or
`absent`. the second positional word becomes `ensure`, so the line above sends
`ensure = "1.3.0"` and every host answers

```
package resource has invalid ensure "1.3.0"
```

which at least fails loudly. the same is **not** true from an orchestration
step: `function = "package"` with `args = { name = "...", version = "..." }`
silently drops `version`, defaults `ensure` to `present`, and an
already-installed agent is a no-op reported as success. a whole rollout that
upgraded nothing and said it worked.

**a version pin only exists in the declarative `package` resource.** the only
way to roll a pinned upgrade is to change the config repo and then control
*when* each host converges.

### what `konfig run --batch` gives you, and what it does not

```sh
konfig run --fact env=prod --batch 10% converge
```

it gives you: waves of 10% of the matched online agents, each wave waited on for
up to `batchWaveTimeout` (2 minutes) before the next goes out, and
`konfig jobs cancel <id>` to stop before the next wave.

it does **not** give you, and these matter:

- **it never stops on failure.** with no health gate, `runBatched` logs and
  continues. a wave in which every host failed is followed by the next wave.
- **it does not wait for hosts to come back.** it waits for task *results*. a
  wave that restarts its agents returns no results at all, waits out the full
  two minutes, and proceeds.
- **wave membership is arbitrary and unstable.** `ListAgents` has no
  `ORDER BY`, so the order is whatever Postgres returns. a wave may contain
  every replica of one service, and a re-run will not reproduce the same waves.
- **offline hosts are skipped**, pre-recorded as failed. they do not get the
  upgrade.
- the job dies with the controlplane (see above).

so: `--batch` is pacing, not safety. **use an orchestration when the thing being
rolled matters**, because only an orchestration step carries a health gate.

### the recipe

three steps, and the first one is a deployment setting.

**1. take the automatic rollout out of the way.** on the controlplane:

```
CONVERGE_ON_SYNC=false
```

(`1/true/yes/on` and `0/false/no/off`, case-insensitive; anything else is
ignored with a warning naming the variable and falls back to the default.)

the drift check then applies merged changes instead, spread deterministically
across `DRIFT_INTERVAL` (five minutes by default, sixteen converges in flight at
a time). that is pacing, but still no gate - so for the merge that carries an
agent version bump, also disable drift for the duration:

```
DRIFT_INTERVAL=0
```

both are read once at startup, so each change is a controlplane restart. make
them before the rollout and undo them after it, never while a batched job or an
orchestration is running (see
[upgrading the controlplane](#upgrading-the-controlplane)).

with both off, merging the pin no longer rolls out on its own. what still
converges a host is per host: an agent starting (a reboot, a restart), an agent
coming back after being marked offline, a change in its facts, and any reactor
or schedule that converges. expect a few hosts to pick up the pin early.

**2. merge the pin**, and confirm nothing moved: `konfig agents` should show the
fleet unchanged, and `konfig plan --ref main` reports the difference the merge
will make when it is applied.

**3. drive the rollout with a gated orchestration**, declared in the same repo:

```hcl
orchestration "agent-rollout" {
  step "web" {
    function = "converge"
    batch    = "10%"

    requirement {
      fact     = "role"
      operator = "equals"
      value    = "web"
    }

    wait {
      for     = "online"   // heard from again *after* this wave ran
      timeout = "10m"
    }
  }
}
```

then `konfig orchestrations run agent-rollout`. when it is done, put
`DRIFT_INTERVAL` back, and `CONVERGE_ON_SYNC` too if you want merges to roll
out immediately again.

notes on the shape:

- `function = "converge"` rather than `"package"`, because converge dispatches
  the host's whole rendered desired state - including the pin you just merged -
  and the ad-hoc `package` function cannot carry a version at all.
- `for = "online"` rather than `"converged"`. the online gate asks whether the
  host has been heard from since the wave's wait ended, which is the question
  you want answered: did it come back. the converged gate only counts a converge
  *dispatched* after that point. the converge a restarted agent gets when it
  re-registers normally goes out before the wave's two-minute wait is over, so
  it does not count, and with drift and converge-on-sync off nothing sends
  another. every wave would time out.
- expect the step, the run, and `konfig orchestrations run` (exit 1) to report
  failure even when every host upgraded. a step succeeds only when every target
  returned and none failed, and an agent that restarts itself never returns.
  the gate is the real verdict: a wave whose hosts are not back within the
  timeout stops the step before the next wave, and the controlplane logs
  `a wave did not come back; stopping the rollout` with the hosts it was
  waiting for.
- one tier per orchestration, run one after the other. a second step in the
  same orchestration does not work as a second gate: `require` only lets a step
  through when the step it names succeeded, which an agent-upgrade step never
  does, and without `require` the run either stops after the first step or,
  with `continue_on_failure = true`, carries on into the next tier even when
  the first tier's gate failed. inside a step there is no ordering, and wave
  membership is arbitrary (see above).

a cheaper version of the same thing, without an orchestration, is to merge the
pin with both settings from step 1 in place and then fan converges out by hand:

```sh
konfig run --fact role=web --batch 10% converge
```

that is pacing with no gate and no stop-on-failure - acceptable for a fleet
where a host that does not come back is not an outage, and not otherwise.

### confirming it landed

there is no agent-version fact, and nothing on `/agents` reports the agent's
build - the agent logs its version at startup and reports nothing. the two ways
to check:

- `konfig agents` for liveness, and the host's own journal
  (`journalctl -u konfig-agent | grep 'starting agent'`) for the version: the
  startup line carries `version`, `commit` and `build`.
- if the patch feature is on (`KONFIG_ADVISORIES_ENABLED=true`),
  `konfig run --fact ... query packages` followed by
  `konfig inventory <agent>` lists `konfig-agent` with its installed version.
  the inventory read 404s when the feature is off.

for stragglers, `konfig jobs rerun <id>` re-dispatches to the online hosts that
failed, as a new job. two things to know before using it on an agent-upgrade
job: every host in that job is recorded as failed (the timeout sweep fails the
results that never came), so the rerun targets all of them, not just the
stragglers; and a rerun is never batched or gated, whatever the original was.
hosts already on the new version find the pin satisfied and do nothing, but
every host still on the old one upgrades and restarts at once.

---

## backups

**this is the section to read if you read nothing else.** konfig's state is in
three places, only one of which is a database.

### 1. `KONFIG_MASTER_KEY` - back this up first, and separately

a 32-byte key, base64. it wraps every organisation's sealing private key in the
`org_keys` table with NaCl secretbox. those private keys are what open every
`ENC[...]` value committed to every config repo.

**there is no key id and no key version.** `org_keys` is keyed on
`organisation_id` as its primary key, one row per org, so two wrapped copies
cannot coexist. there is no re-wrap command, no migration, no admin route, and
no CLI subcommand.

**lose this key and a full Postgres backup is worthless for every sealed
secret.** and the failure is quiet: the controlplane starts normally with the
wrong key, nothing validates it at boot, and `EnsureOrgKeypair` happily returns
the existing row. what you see instead is that reveals start failing at dispatch
time - the literal string `ENC[AAAA...]` is written into hosts' config files as
the value, and an audit entry is recorded per failure:

```sh
konfig audit --action secrets.reveal   # outcome: failure
```

the only reminder in the tooling is the line `make env` prints when it
generates one: *"keep it, back it up, and do not commit it"*.

### 2. the database

everything of record. including, notably, things that look like they would be
elsewhere:

- artifact and file content, as `files.content BYTEA` - not on disk, not in
  object storage.
- the wrapped org sealing keypairs.
- agent identities (public key + sha256 of the issued credential).
- the audit log, which is the durable record of fleet events (the NATS stream
  is not - see below). it is kept forever unless `RETENTION_DAYS` is set, which
  prunes it along with task, job and orchestration-run history.

a plain `pg_dump` is sufficient. nothing is stored outside the database that the
database refers to by path. under compose, run it inside the database container,
which already has the credentials in its environment:

```sh
docker compose exec -T database sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > konfig.dump
```

and restore with the controlplane stopped:

```sh
docker compose exec -T database sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < konfig.dump
```

### 3. the config git repository

profiles, values, modules, reactors, orchestrations, schedules and the ssh
inventory are declared in the org's repo and **cannot be written over the API or
the console**. the database holds a reconciled projection that git sync rebuilds.
back it up the way you back up any repository. a lost repo is not re-derivable
from anything. a lost database is largely re-derivable from the repo plus
re-enrolment, with one large exception: the org sealing keypairs exist only in
the database, so without it every `ENC[...]` value in the repo is unreadable and
has to be sealed again.

### 4. the rest of the controlplane's environment

not state, but not reproducible either. apart from `KONFIG_MASTER_KEY`, losing
one of these is an outage rather than data loss:

| what | losing it costs |
|---|---|
| `KONFIG_MASTER_KEY` | **every sealed secret, permanently** |
| `JWT_SIGNING_TOKEN` | every live session and saved CLI token |
| `NATS_CONTROLPLANE_PASSWORD` / `NATS_AGENT_PASSWORD` | the bus; the agent one is deployed to every host |
| `AGENT_ENROLMENT_TOKEN` | little once an organisation has claimed it: the organisation's copy is in the database, and `konfig agent-token` reads it back |
| `GITHUB_APP_PRIVATE_KEY`, `GITHUB_CLIENT_SECRET` | private repo clones, github sign-in |
| `KONFIG_SSH_KEY`, `KONFIG_SSH_KNOWN_HOSTS` | the agentless fleet |
| `KONFIG_APPLIER_BINARY` | agentless converge (re-shippable) |

### what is not backed up, by design

- the NATS `EVENTS` stream (memory-backed; see disaster recovery).
- per-host agent state under `/etc/konfig`: the identity keypair (`agent.key`),
  the issued credential (`agent.credential`), and the converged-state marker
  (`converged.json`). how much this costs depends on what is lost:
  - **credential only**, keypair intact: the agent re-enrols on the same public
    key, the controlplane re-issues, and nobody is involved. this is why the org
    token stays in `agent.env` after enrolment.
  - **the keypair too**: the agent generates a new one, presents it under the
    same agent id, and is refused *terminally* -
    `agent id is already enrolled with a different key; revoke it first` - and
    stops asking. its messages then carry the org token, which the
    controlplane refuses for an id that has enrolled, so the host is cut off
    until somebody runs `konfig enrolments revoke <agent-id>`. the revoke
    admits it on the org token straight away, but it only enrols on its new
    key the next time the agent restarts.
  - the marker: one full check pass on the next converge, nothing more.

  so `/etc/konfig/agent.key` is the file worth including in a host image backup,
  and a rebuilt host is a `konfig enrolments revoke` and an agent restart away
  from clean either way.

### restoring from an older dump

agents reconcile themselves. each one resends its full fact map every
`factsResendInterval` (two minutes) regardless of whether anything changed,
precisely so a controlplane restored from an older backup converges back to the
truth within one window rather than staying wrong forever. the controlplane also
asks directly - `facts_request` - for any agent whose fingerprint it cannot
place. the exception is a host that enrolled after the dump was taken: see
[recovery order](#recovery-order).

---

## rotating secrets

### `KONFIG_MASTER_KEY` - not rotatable

there is no supported rotation. no key-version column, no re-wrap path, no
command. doing it by hand means: stop every controlplane, read every `org_keys`
row and unwrap with the old key, re-wrap with the new one, write back, start
with the new key. it is an atomic cutover with no staging, and nothing in the
repo does it for you.

treat it as a key you generate once and protect, not one you rotate on a
schedule.

### the organisation enrolment token - zero downtime, with one condition

`POST /organisation/agent-token`, manager-only, in the console under access. it
is deliberately not in the CLI - `konfig agent-token` reads it and nothing more,
because regenerating it detaches the fleet.

**already-enrolled agents do not care.** an agent generates a keypair on first
boot, exchanges the org token for a credential of its own exactly once, and
presents that credential forever after. `identity.enrol` short-circuits once
enrolled, so the org token is never presented again. the controlplane checks the
per-agent credential first and *refuses* an enrolled agent that presents the org
token.

the condition: **agents that never successfully enrolled fall back to the org
token**, and rotation cuts them off. check first:

```sh
konfig enrolments            # recorded identities
konfig enrolments pending    # recorded but awaiting approval: no credential yet
konfig agents                # every agent that is beating
```

an agent that is beating but absent from the first list is still on the org
token, and rotation cuts it off. a pending agent is refused until it is
approved, and once approved it collects its credential by re-enrolling with the
org token, so approve pending agents before rotating or give them the new token
afterwards. an agent without a credential of its own says so at startup:

```
running on the organisation's enrolment token; retrying for a credential of this agent's own
```

after rotating, put the new token wherever new hosts get their `agent.env` from
(an image, an install script), and into `AGENT_ENROLMENT_TOKEN` if the
deployment sets it. a restart will not undo the rotation, because the
controlplane only *claims* `AGENT_ENROLMENT_TOKEN` for an organisation that has
no token, but the stale value no longer matches anything. enrolled hosts keep
working on the old `agent.env`. update theirs too when convenient: the token in
that file is what lets a host that loses its credential re-enrol on its own.

to cut off one host rather than the fleet: `konfig enrolments revoke <agent-id>`.
that deletes its identity, so the credential it holds no longer admits it to the
organisation. the host does not re-enrol by itself; it keeps presenting the
revoked credential. to readmit it, delete `/etc/konfig/agent.credential` on the
host and restart the agent, which then enrols afresh with the org token.

### `JWT_SIGNING_TOKEN` - restart, and everyone is logged out

one HS256 key signs everything: the console session cookie, the CLI bearer token
`konfig login` saves to `config.json` (see
[configuration precedence](#configuration-precedence)), and any CI token.
verification uses a single key with no `kid` header and no previous-key
fallback, and there is no session table - the JWT *is* the session.

so rotation is: change it, restart, and every live session and every saved CLI
token is invalid immediately. there is no zero-downtime path without multi-key
verification, which does not exist.

tokens expire after `JWT_TOKEN_EXPIRY` hours (default 72) anyway, so a
compromise has a bounded blast radius even without rotating.

### NATS passwords - a fleet-wide redeploy

the controlplane and the agents authenticate as two different NATS users
(`controlplane` and `agent`) defined in `packaging/nats/nats.conf`, with the
passwords interpolated from the broker's environment. both are carried as
userinfo inside `NATS_URL`, read once at process start; nothing re-reads it and
nothing wires SIGHUP.

rotating `NATS_AGENT_PASSWORD` therefore means: update the broker, and update
`/etc/konfig/agent.env` on **every host**, and restart every agent. the config
supports one password per user, so old and new cannot be staged. worse, a
permanently closed connection exits the agent process (`os.Exit(1)`), relying on
systemd to restart it - so the window between changing the broker and changing
the hosts is a fleet-wide crash loop.

if you must: roll the new `NATS_URL` out to `agent.env` **first** with konfig
itself, as a `file` resource with no `service` watch. restarting an agent
before the broker changes puts it on a password the broker does not accept yet;
left alone, the running agents keep the connection they already have. verify
the file everywhere, then change the broker. each agent's reconnect is refused,
nats.go gives up after the same auth error twice, the agent exits, and systemd
restarts it on the new file. every agent drops off for a moment; there is no way
to make it seamless.

`NATS_CONTROLPLANE_PASSWORD` is a broker change plus a controlplane restart.

### everything else

| secret | cost |
|---|---|
| `GITHUB_APP_PRIVATE_KEY` | restart; cached installation tokens keep working until expiry |
| `GITHUB_CLIENT_SECRET` | restart; only in-flight logins break |
| `BASIC_AUTH_PASSWORD` | restart; already-issued JWTs survive, nothing re-checks it |
| `DATABASE_PASSWORD` | change the role's password in Postgres (`ALTER ROLE`), then restart the controlplane with it. the controlplane reads it through `DATABASE_URL`, which compose builds from it, and the postgres image only reads `POSTGRES_PASSWORD` when it first initialises the volume, so editing `.env` alone locks the controlplane out. |
| `KONFIG_SSH_KEY`, `KONFIG_SSH_KNOWN_HOSTS` | **none** - both files are cached by path and revalidated on mtime, so replacing either takes effect on the next dial. the only secrets here that rotate hot. |
| git webhook secret | **no rotate path exists.** it is a capability in the URL, generated on git-source insert and preserved across updates. changing it means deleting and re-creating the git source, then reconfiguring the webhook on the forge. |

---

## rollback

### rolling back agents

**the documented upgrade path does not run in reverse.** the agent converges a
pinned package by shelling out to `apt-get install -y name=version` (or
`dnf install name-version`). apt refuses a downgrade under `-y` without
`--allow-downgrades`, and dnf treats an older NEVRA as already satisfied. konfig
passes neither flag and has no `downgrade` verb.

the failure is at least loud, on every converge until it is resolved. on apt
the install itself fails, with apt's own

```
E: Packages were downgraded and -y was used without --allow-downgrades.
```

where the install instead exits 0 without downgrading, `confirmVersion` re-reads
the installed version and fails the resource. its closing hint is written for a
version the host spells differently, and does not apply here:

```
package "konfig-agent" installed as "1.3.0", which does not satisfy the declared version "1.2.0": declare the version the way dnf spells it
```

to actually roll an agent back you need an out-of-band step on the host -
`apt-get install --allow-downgrades konfig-agent=1.2.0`, or removing and
reinstalling - which you can fan out with `konfig run command`, batched.
`install.sh` with `KONFIG_VERSION` set is the other route on hosts that were
installed that way.

### rolling back the controlplane

**migrations are forward-only.** there are no `.down.sql` files, no down
direction in the runner, and no revert command. a rollback means running an
older binary against a newer schema.

the older binary will start - the runner only applies files it has not seen, and
an unknown `schema_migrations` row is simply ignored. whether it *works* depends
on which migrations you are rolling back past. the destructive ones, in order of
how much they matter:

- **`0020_task_state_store.sql`** moves each task payload's `state` key into a
  content-addressed `task_states` table and **strips it from `tasks.payload` in
  place**. an older binary reading `payload->'state'` finds nothing. the state
  survives in `task_states`, keyed by `tasks.state_hash`, but nothing puts it
  back.
- **`0021_task_result_dedupe.sql`** blanks `tasks.result` where it duplicated
  the report text. older readers that only knew `result` show empty output. the
  text survives in `tasks.report`, but nothing copies it back.
- **`0025_profile_value_name_unique.sql`** deletes duplicate profiles and values
  (keeping the newest per name) and adds UNIQUE constraints. an older binary
  that considered a duplicate legal now gets a constraint violation on write.
- **`0019_operational_foreign_keys.sql`** deletes orphaned rows, nulls some
  organisation ids, and adds eight `ON DELETE CASCADE` foreign keys. an older
  binary that wrote a task for an agent it had not stored now violates
  `tasks_agent_id_fkey`.
- **`0024_declarative_foreign_keys.sql`** makes thirteen org-scoped tables
  cascade on organisation delete. deleting an org now takes its declared config
  with it.
- **`0018` / `0022`** convert timestamp columns to `timestamptz`. no stored
  value shifts, because they were already UTC, so this matters least; it is
  listed because there is no down step here either.

and the config format: if the repo has started using blocks the older binary
does not know, git sync fails outright on the whole document and nothing
renders.

**the practical rule:** a controlplane rollback is safe *within* a schema
version and unsafe across one. before upgrading, take a `pg_dump`; if you have
to go back across a migration, restore the dump beside the old binary rather
than pointing the old binary at the migrated database. the only test coverage
that exists is n-1 → n forward (`internal/storage/upgrade_test.go`), and only
for the most recent pair.

---

## schedules and the controlplane's clock

a `schedule` block's `cron` is matched to the minute against the
controlplane's own local clock, not utc and not the clock of whoever wrote
it. that is the zone the process starts in: `TZ` if it is set, otherwise the
host's (`/etc/localtime`); the official image has no zone of its own, so it
is utc unless you set `TZ`. the controlplane embeds the zone database, so
`TZ=Europe/Amsterdam` works on the minimal image too. the zone it settled on
is logged once at startup, as `schedule watcher starting` with `timezone`
and `utc_offset`.

because it is wall-clock matching, a daylight-saving change behaves the way
cron does: on the day the clock skips an hour, a schedule inside that hour
(`30 2 * * *` in most of europe) does not fire at all, and on the day it
repeats an hour it fires twice, an hour apart - the 45-second window that
stops one occurrence firing twice is far too short to catch a repeat an hour
later. if a run must happen exactly once a day, schedule it outside
01:00-03:00, or run the controlplane in utc.

every schedule the api returns carries `next_run_at`: the next minute it
will fire, computed by the controlplane on that same clock and sent as an
instant. the console shows it as "in 7h", with the exact time in the
reader's own zone on hover, so nobody has to convert from the
controlplane's. a schedule with no `next_run_at` is one whose expression no
calendar satisfies (`0 0 30 2 *`): it syncs, but it will never fire, and
the console says so on its page.

## scripting konfig

everything below is the machine-facing half of the cli: what a pipeline reads
instead of prose.

### exit codes

one convention, every command:

| code | meaning |
|---|---|
| 0 | everything asked for succeeded |
| 1 | the work ran and something failed - a failed resource, a failed agent, a partial fan-out |
| 2 | the command line was wrong |
| 3 | the controlplane could not be reached, or refused the session |
| 4 | the command ran correctly and found a difference |

4 is the one worth understanding. a gate's finding is not a failure, and while
the two shared a code there was no way to tell `konfig plan` saying "this ref
would change three hosts" from `konfig plan` failing to produce a plan at all -
a ref that will not check out, an organisation with no git source, a
controlplane that panicked. the shipped `config-check` action worked around it
by grepping the report's headline, which made the gate's correctness depend on a
format string. so:

```sh
konfig plan --ref "$GITHUB_HEAD_REF"
case $? in
  0) echo "no changes" ;;
  4) echo "this ref would change something" ;;
  *) echo "the plan did not run"; exit 1 ;;
esac
```

`konfig plan --exit-zero` turns 4 into 0, for a caller that wants the report
rather than the gate.

a command killed by a signal reports the shell's usual `128 + signal`:
`konfig events | head` leaves konfig with 141 (SIGPIPE, visible under
`set -o pipefail`), which is normal and not part of the scheme above.

### output

`-o json` prints the controlplane's own response body, so the shape is the api's
rather than one the cli invented. an unrecognised format is a usage error rather
than a silent fall-through to the human rendering - `-o yaml` used to print
tab-aligned prose and exit 0, which is the worst thing a pipeline can be handed.

with `-o json`, stdout carries the document and nothing else: narration is left
out, and errors and warnings go to stderr, so `konfig ... -o json | jq` is safe.
`konfig events` is the exception to the document shape: it emits one compact
object per line, because a stream has no end to put a closing bracket on.

`konfig run -o json` waits for the fleet and prints the terminal report, not the
dispatch envelope. it exits 1 when an agent failed or did not return, which is
the whole point: the envelope carries no outcome, so a script that read it could
not see a failure at all.

### configuration precedence

flag, then environment, then the config file `konfig login` writes
(`~/.config/konfig/config.json` on linux, the OS user config directory
elsewhere), then the default. the file holds only the endpoint and the token, so
the output format comes from `-o` or `KONFIG_OUTPUT` alone:

| setting | flag | environment |
|---|---|---|
| controlplane url | `--endpoint` | `KONFIG_ENDPOINT` |
| session token | `--token` | `KONFIG_TOKEN` |
| output format | `-o` | `KONFIG_OUTPUT` |

the default endpoint is `http://localhost:8080`, which is the bare binary's
port. compose publishes `:10720`, and that mismatch is the most common first-run
failure - the unreachable error says so rather than leaving you to find it.

### running against the fleet from a pipeline

`konfig run` with neither `--fact` nor `--agent` reaches every agent in the
organisation, as root. it refuses to do that without `--yes`, so a dropped
`--fact` in a script is a usage error rather than a fleet-wide command. preview
with `--targets`, which dispatches nothing and prints the hosts a selector
matches.

---

## capacity

`/metrics` on the controlplane is hand-written Prometheus exposition, and it is
**unauthenticated in every mode** - it is registered on the root router before
the authenticated subrouter, deliberately, alongside `/health` and `/readyz`. it
reports deployment-wide numbers only: never an org id, an agent id, a repo url,
or a resource name.

`examples/grafana/` ships a dashboard and ten alert rules. its README's scrape
config targets `controlplane:10720` (the compose port); the binary's own
default is `8080`.

**the agent exposes no metrics at all.** everything about agent health is
inferred controlplane-side.

### the signals that say "you need a bigger deployment"

| signal | metric | what it means |
|---|---|---|
| database pool saturated | `konfig_db_wait_total` rising | queries are queuing for a connection. the pool is 25 per controlplane (`DATABASE_MAX_CONNS`) against a stock Postgres limit of 100. **this is the first wall you hit.** |
| drift sweep overruns its interval | `konfig_drift_sweep_overruns_total` > 0 | the sweep is paced across the interval on purpose, so a long sweep is not a slow one and the duration histogram cannot tell you which is which - this counter can: it counts the sweeps that stopped sleeping and drained, which is the fleet outgrowing the pacing. two levers, and they are not equivalent: `DRIFT_WORKERS` (16) buys throughput outright, and `DRIFT_INTERVAL` buys it by giving up detection latency. **do not add a replica for this** - the drift sweep is not coordinated across replicas (see [replicas](#replicas)), so a second one doubles the converge dispatches and shortens nothing. |
| events being dropped | `konfig_events_dropped_total` > 0 | the 4096-deep event queue is full and a single publisher goroutine is the ceiling. **reactors stop firing on the dropped events.** usually a slow broker. |
| converges failing or slowing | `konfig_converges_total{result="failed"}`, `konfig_converge_duration_seconds` p95 | duration is dispatch to result. the top bucket, 600s, sits past the 5-minute task timeout, so a result that arrives after the sweep has already failed its task still lands in a real bucket rather than +Inf. a task that never returns is not in the histogram at all; it is in `konfig_task_timeouts_total`. |
| tasks never returning | `konfig_task_timeouts_total` | agents are not answering within `taskTimeout`. expected during agent upgrades (see above); otherwise investigate. |
| bus health | `konfig_nats_connected`, `konfig_nats_reconnects_total` | a controlplane with a dead bus still serves a perfectly healthy `/health` - use `/readyz`, which checks the bus and the database. |
| git sync falling behind | `konfig_git_sync_age_seconds`, `konfig_git_sources_failing` | the watcher syncs every org **sequentially** every two minutes, so one slow clone delays every other org by up to `CloneTimeout` (10m). |
| fleet size | `konfig_agents{status=...}` | offline + unreachable are both hosts a fan-out will not reach. |

### signals that exist only in the log

these are real saturation points with no metric. grep for them:

- `fleet ingest is falling behind; the message bus is being held up` - the
  inbound queue (12 shards × 256) has been full for 5 seconds. **this is the
  controlplane's primary saturation point and it is invisible on `/metrics`.**
  it blocks rather than drops, on purpose: dropping a heartbeat marks a live
  host offline.
- `message bus error` - includes NATS slow-consumer drops. no counter.
- `refusing a task: one is already running and another is queued` - the agent's
  whole capacity is one running task plus one queued. the third is refused in
  milliseconds with a reason, rather than timing out five minutes later.
- `event queue full, dropping event` - paired with the metric above.
- per-SSE-client event drops (64-deep buffer) are **silent** - no log, no
  counter.

### the fixed bounds, for sizing

| bound | value |
|---|---|
| database pool | 25 per controlplane (`DATABASE_MAX_CONNS`), floor 2 |
| statement / lock / idle-in-txn timeout | 15s / 5s / 30s (session defaults) |
| fleet ingest | 12 shards × 256 messages |
| event queue | 4096, single publisher |
| drift converge workers | 16 (4 for ssh) |
| reactor workers | 8 fires, 4 webhooks |
| NATS pending per subscription | 4096 messages / 16 MiB |
| agent task queue | 1 running + 1 queued |
| request body | 12 MiB; uploaded file 10 MiB |
| artifact over the bus | bounded by NATS `max_payload`, ~786 KB against a 1 MB default after base64 |
| heartbeat | 10s + up to 3s jitter, per agent |

at 10 seconds a beat, a 10,000-agent fleet is roughly a thousand heartbeat
writes a second. the fingerprint protocol is what makes that survivable - eleven
beats in twelve are a two-column `last_seen`/`status` update rather than a
rewrite of the row and its facts jsonb.

### alerting

the shipped rules cover the bus (down or flapping), readiness (a blackbox probe
of `/readyz`), stale git sync, task dispatch failing, the fleet not converging
or mostly failing, dropped events and failing reactors. of the saturation
signals above, only `konfig_events_dropped_total` is covered. at minimum add
`konfig_db_wait_total`, and a log-based alert on `fleet ingest is falling
behind`.

---

## disaster recovery

### the controlplane is stateless apart from Postgres - confirmed, with two asterisks

there are exactly two filesystem writes in the controlplane process, both
`os.MkdirTemp` with a deferred `RemoveAll`: the shallow clone git sync does, and
the full clone `konfig plan --ref` does. no state directory, no on-disk cache,
no artifact storage - file content is `files.content BYTEA` in Postgres and
travels to agents over NATS request/reply by sha256.

the two asterisks:

1. **read-only files it needs**: the SSH key and known_hosts, the applier
   binary, the console's static build. these are configuration to re-provision,
   not state to restore.
2. **one piece of in-memory state does not self-heal**: an orchestration run's
   driver goroutine. the row is created `running` and only the driver writes a
   terminal status, so a controlplane that restarts mid-run leaves the row
   `running` until retention prunes it, which is never unless `RETENTION_DAYS`
   is set. nothing sweeps it on boot. everything else in memory -
   cancelled jobs, metrics counters, reactor cooldowns, render and token caches
   - either rebuilds itself or is harmless to lose. the partial-converge
   baseline is explicitly persisted and reloaded.

### the JetStream events stream is lost on restart, and that is by design

there is exactly one JetStream object in the whole system:

```
stream   EVENTS
subjects events.>
storage  memory
retention limits
max msgs 10000
max age  24h
replicas 1
```

memory-backed, one replica, and the compose broker mounts no volume - so a NATS
restart empties it and every consumer cursor with it. what you lose:

- the history the console's events page replays when it opens (`?history=N` on
  the event stream). `konfig events` only tails live events, so it loses
  nothing.
- any external consumer's position (`examples/event-consumer` is the only
  durable consumer in the tree, and only with `-durable` set).

what you **do not** lose: the durable record. `audit_log` in Postgres is the
answer to "who did what", and the reactor engine subscribes live on a queue
group rather than through JetStream, so reactors keep working across a NATS
restart - they simply do not see events emitted while the bus was away.

one operational trap: `EnsureEventStream` calls `AddStream` and tolerates
`ErrStreamNameAlreadyInUse` - which is also what the server returns when a
stream of that name exists with a *different* config. there is no
`UpdateStream` anywhere. so if a future release changes `MaxAge`, `MaxMsgs` or
`Storage`, **an existing deployment silently keeps the old config** until
someone deletes the stream by hand. if JetStream is unavailable entirely the
controlplane still boots, degraded to live-only pub/sub.

if event history matters to you, run a durable external consumer that writes
somewhere you control, or read `konfig audit`.

### recovery order

1. Postgres, from a dump (see [the database](#2-the-database)), with the
   controlplane stopped.
2. the controlplane environment, `KONFIG_MASTER_KEY` first.
3. NATS. the stream re-creates itself on the controlplane's next boot; the
   history does not come back.
4. the controlplane. migrations run on boot; the dispatch baseline reloads.
5. check the master key, since nothing else will: converge one host that has a
   sealed value, then look for reveal failures.

   ```sh
   konfig run --agent <agent-id> converge
   konfig audit --action secrets.reveal --since 15m   # should list nothing
   ```

6. agents reconcile themselves. an agent that kept `/etc/konfig` presents its
   existing credential and is recognised.

if the **database** was restored from a dump taken before some hosts enrolled,
those hosts hold a credential the `agent_identities` table no longer knows
about. the controlplane does not recognise it and falls back to treating it as
an org token, which it is not. with a global `AGENT_TOKEN` set the heartbeat is
refused; without one the host is admitted as an agent belonging to no
organisation. either way it drops out of its organisation's fleet. a host whose
credential was re-issued after the dump is refused too, for not matching the
restored hash. the fix is per host: delete `/etc/konfig/agent.credential`
(leaving `agent.key`) and restart the agent, which re-enrols with the org token.

finding them: the controlplane logs each refusal with the agent id, as
`rejecting heartbeat from agent: invalid token`, and counts it in
`konfig_agent_auth_total{result="refused"}`. a host admitted with no
organisation leaves no such trace and is simply missing from `konfig agents`,
so check that list against your own inventory.

a fleet whose hosts kept `/etc/konfig`, whose config repo is intact and whose
dump is newer than its last enrolment needs nothing done to it during any of
this. the agents will have been logging failed publishes and retrying
throughout.
