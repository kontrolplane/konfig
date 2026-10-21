# monitoring konfig

the controlplane serves prometheus text at `/metrics`. the endpoint is public,
like `/health`, because a scraper has no session. so it reports
deployment-wide counts only: never an organisation id, a repo url, an agent id
or a resource name.

this directory answers "is konfig healthy" for somebody who did not write the
metrics.

| file             | what it is                                                      |
| ---------------- | --------------------------------------------------------------- |
| `dashboard.json` | a grafana dashboard over the series `/metrics` serves           |
| `alerts.yml`     | ten alerts in three groups, in prometheus rule format           |

## scrape it

```yaml
# prometheus.yml
global:
  scrape_interval: 15s

scrape_configs:
  - job_name: konfig
    metrics_path: /metrics
    static_configs:
      - targets: ['controlplane:10720']

rule_files:
  - alerts.yml
```

`controlplane:10720` is the compose service name and the port compose runs it
on. the controlplane listens on `PORT`, which defaults to 8080 in the binary;
`compose.yaml` sets `PORT=${SERVER_PORT}`, and `.env.example` sets that to
10720. the image's `EXPOSE 10720` does not change the default, so a container
started without `PORT` is on 8080. use whatever your deployment sets, here and
in every snippet below.

### probe `/readyz` as well

there are two health endpoints and they answer different questions.

- **`/health`** is liveness: the process is up and serving. it deliberately
  checks nothing else, because a controlplane whose database is briefly away
  should be waited for rather than killed and restarted into the same outage.
- **`/readyz`** is readiness: 200 when this instance can do its job, **503**
  when the message bus or the database is unreachable. the body names which
  one, as plain text.

readiness is an endpoint, not a metric, and the database half of it appears
nowhere on `/metrics`. so two of the shipped alerts read it through a
[blackbox_exporter](https://github.com/prometheus/blackbox_exporter) probe:

```yaml
# blackbox.yml
modules:
  readyz:
    prober: http
    timeout: 5s
    http:
      valid_status_codes: [200]
      preferred_ip_protocol: ip4
```

```yaml
# prometheus.yml, under scrape_configs next to the konfig job
  - job_name: konfig-readyz
    metrics_path: /probe
    params:
      module: [readyz]
    static_configs:
      - targets: ['http://controlplane:10720/readyz']
    relabel_configs:
      - source_labels: [__address__]
        target_label: __param_target
      - source_labels: [__param_target]
        target_label: instance
      - target_label: __address__
        replacement: blackbox:9115
```

the `job_name` matters: `KonfigControlplaneNotReady` and
`KonfigReadinessFlapping` select `probe_success{job="konfig-readyz"}`. if you
name the job something else, change the selector in `alerts.yml` to match.

if you do not run blackbox, drop those two rules and keep `KonfigNatsFlapping`,
which covers the bus half of readiness from `/metrics` alone. the database half
is then uncovered. `konfig_db_connections` is no substitute: it is read from
the controlplane's local connection pool and keeps being served while the
database is down. the git source series (`konfig_git_sources`,
`konfig_git_sources_failing`, `konfig_git_sync_age_seconds`) do the opposite
and drop out of the scrape when the query behind them fails, so during a
database outage `KonfigGitSyncStale` goes quiet rather than firing.

for an orchestrator, use `/readyz` as the readiness probe and `/health` as the
liveness probe, never one endpoint for both:

```yaml
readinessProbe:
  httpGet: { path: /readyz, port: 10720 }
  periodSeconds: 10
livenessProbe:
  httpGet: { path: /health, port: 10720 }
  periodSeconds: 10
```

## import the dashboard

grafana → dashboards → new → import → upload `dashboard.json`. the dashboard
takes its datasource from a `datasource` variable rather than a hard-coded uid,
so import asks for nothing: it opens on your default prometheus datasource, and
the dropdown at the top switches it.

to provision it instead, copy `dashboard.json` into the provider's path:

```yaml
# /etc/grafana/provisioning/dashboards/konfig.yml
apiVersion: 1
providers:
  - name: konfig
    type: file
    options:
      path: /var/lib/grafana/dashboards/konfig
```

## how to read it

the top strip is the whole answer. everything below it explains a bad answer.

- **controlplane** / **nats**: serving, and able to reach agents. these are
  different questions: a controlplane with a dead bus answers `/health`
  perfectly while no task reaches any host.
- **git sync age**: time since the stalest git source last synced. this one
  fails quietly: nothing errors, no host reports a problem, and the fleet keeps
  applying last week's configuration. a source that has never synced counts as
  zero here.
- **sources failing**: git sources whose last sync returned an error.
- **agents online** / **agents offline**: offline counts offline and
  unreachable together, because both are hosts a fan-out will not reach.
- **dispatch failures**: tasks in the last hour that could not be published,
  so the work never left the controlplane.

two panels below need a note, because their obvious reading is wrong:

- **resources converged**: a fleet at rest is almost entirely `unchanged`. a
  rising `changed` with no deploy behind it is drift being corrected. that is
  konfig working, and still worth knowing about.
- **drift sweeps**: a sweep is paced across the drift interval by design, so a
  long sweep is not a slow one. watch how it changes, not its absolute value.
  the signal that the fleet has outgrown the pacing is
  `konfig_drift_sweep_overruns_total`, which counts sweeps that did not finish
  inside the interval. it is not on the dashboard; compare it against
  `konfig_drift_interval_seconds` if you add it.

### why a converge is slow

the two panels under **converge duration** answer this between them, one half
each.

- **converge cost by resource kind (p95)**: `konfig_resource_duration_seconds`
  by `kind`, so this is the cost of *one* check. the y-axis is logarithmic on
  purpose. measured against a live fleet, `file`, `sysctl`, `user` and `group`
  check in under a millisecond, `package` and `service` in single-digit
  milliseconds, and an install or an index refresh in tens of seconds. on a
  linear axis every cheap kind sits on the floor and the panel says nothing.
- **where converge time goes**: `rate(..._sum)` by kind, so this is
  check-seconds spent per second of wall clock across the whole fleet. this is
  the one that says which kind actually costs you, and the two panels often
  disagree: a kind that is cheap per check but checked ten thousand times
  outweighs an expensive kind checked twice.

the `kind` label is the bounded set in `types.Kinds` plus `other`. it is never
the resource id, which is operator-authored, carries a name, and would put
tenant data on an unauthenticated endpoint. a kind appears only once a resource
of it has been checked, so a fresh controlplane shows nothing here until the
first converge returns.

**both panels have a one-millisecond floor.** the agent reports a resource's
duration as whole milliseconds (`time.Since(started).Milliseconds()`,
`internal/agent/state.go`), truncated, so a check under a millisecond is
recorded as *zero*, not as a small number. two consequences:

- p95 for a cheap kind is pinned to the first bucket (≤1ms), which holds every
  check under 2ms. it tells you the kind is cheap; it cannot tell you whether
  it is 50µs or 900µs.
- **where converge time goes** under-reports cheap kinds rather than ranking
  them low. ten thousand file checks at 0.4ms each are four seconds of real
  work that this panel records as nothing. treat it as a ranking of the
  expensive kinds, which is what it is good at, and not as a full accounting of
  a converge.

the fix would be a microsecond-resolution duration on `types.ResourceResult`.
until then, a converge that is slow for no visible reason most likely has its
time in a kind too cheap to measure, multiplied by volume.

### is the fleet still acting on its own

the bottom row is the autonomous loop, which fails silently by construction:
nothing errors when a reactor does not fire, because nothing asked it to.

- **fleet events**: events emitted, by category, with `dropped` drawn in red.
  dropped should stay flat on zero. a dropped event is a reactor that never
  fires.
- **reactor fires**: `fired`, `cooldown` and `failed`, all seeded at zero, so a
  flat line is a real zero rather than a missing series. `cooldown` is not a
  fault; it is a reactor correctly declining to fire again too soon. cooldown
  rising while fired falls means a matching rule that is too broad.
- **events dropped (1h)** and **reactor failures (1h)**: the same two failures
  as single numbers. anything above zero is worth a look.

## the alerts

`alerts.yml` ships three groups, because they fail at different layers and
route to different people.

**`konfig`**: the controlplane is broken.

| alert                        | fires when                                       | means                                            |
| ---------------------------- | ------------------------------------------------ | ------------------------------------------------ |
| `KonfigNatsDisconnected`     | `konfig_nats_connected == 0` for 5m              | no task reaches any agent                        |
| `KonfigGitSyncStale`         | sync age > 1h for 15m                            | the fleet is converging on a stale commit        |
| `KonfigTaskDispatchFailing`  | dispatch failures rising for 10m                 | work is not reaching hosts                       |
| `KonfigControlplaneNotReady` | `/readyz` probe failing for 3m                   | the bus or the database is unreachable           |
| `KonfigReadinessFlapping`    | > 6 readiness transitions in 30m, for 5m         | in and out of rotation; dispatches lost in gaps  |
| `KonfigNatsFlapping`         | > 3 reconnects in 15m, for 5m                    | the bus flapping, seen without blackbox          |

**`konfig-fleet`**: the controlplane is fine and the fleet is not converging.

| alert                      | fires when                                          | means                                       |
| -------------------------- | --------------------------------------------------- | ------------------------------------------- |
| `KonfigFleetNotConverging` | zero converges in 10m with agents online, for 10m   | the fleet has stopped                       |
| `KonfigConvergesFailing`   | > 50% of converges failing over 15m, for 15m        | converges are happening and coming back bad |

**`konfig-autonomy`**: konfig has stopped acting on itself.

| alert                   | fires when                                  | means                             |
| ----------------------- | ------------------------------------------- | --------------------------------- |
| `KonfigEventsDropped`   | any drop in 15m                             | a reactor that never fired        |
| `KonfigReactorsFailing` | a failure in every 10m window for 15m       | a reactor is structurally broken  |

### what `KonfigFleetNotConverging` does and does not catch

this one covers the gap the other groups leave. every controlplane alert fires
on a controlplane fault. none of them fires when konfig is up, NATS is
connected, git is fresh, dispatch is not failing, and no host has converged in
twenty minutes.

```promql
sum(rate(konfig_converges_total[10m])) == 0
  and on() sum(konfig_agents{status="online"}) > 0
```

the window is two drift intervals. the drift loop converges every online agent
once per `DRIFT_INTERVAL` (default 5m), so ten minutes should hold about two
converges per online agent, and zero means two sweeps in a row produced
nothing. `for: 10m` waits a third interval before paging. that wait also keeps
a controlplane restart from paging during a deploy, since the counters reset to
zero and stay there until the first sweep lands. worst case to page is about
twenty minutes, deliberately: this is "the fleet has stopped", not "a converge
was slow". **raise the window if you raise `DRIFT_INTERVAL`**. it must stay
above two intervals or a healthy fleet trips it between sweeps.

the online-agent guard makes it safe on a fresh install. a deployment with no
agents enrolled correctly converges nothing, and without the guard this would
fire forever on an empty fleet.

it catches:

- the drift loop stopping: a panic in the sweep, or a controlplane that came up
  without its background loops. `DRIFT_INTERVAL=0` disables the sweep, after
  which converges come only from git syncs, reactors and schedules, so a quiet
  fleet trips this too. if you set it to 0 on purpose, drop or rewrite the rule.
- dispatch leaving the controlplane and no result ever coming back: a bus that
  accepts publishes and delivers nothing, agents subscribed to the wrong
  subject, a NATS server partitioned from the fleet but not from the
  controlplane.
- the whole fleet going quiet while still reporting online. agent status comes
  from the heartbeat, and the converge path can break while the heartbeat keeps
  working.

it does not catch:

- **a subset of the fleet.** the metric is deployment-wide by design, with no
  agent id and no organisation id, so 399 of 400 hosts dark while one keeps
  converging looks identical to a healthy fleet. `konfig_agents{status="offline"}`
  moves if the heartbeat stops too; nothing catches a host that heartbeats and
  never converges. per-agent staleness is a query against the agents table, not
  a scrape.
- **converging on the wrong thing.** a fleet converging happily against a commit
  from last month satisfies this alert completely. that is `KonfigGitSyncStale`.
- **converges that fail.** a failed converge still increments
  `konfig_converges_total`, so a fleet where every converge fails keeps this
  alert green. that is `KonfigConvergesFailing`, which is why the two ship
  together.
- **slowness.** this checks that the converge path is alive, not how fast it
  is. a fleet converging at a tenth of its normal rate never trips it; the
  converge duration panel is where that shows.
- **the first twenty minutes after a restart.** they are inside its own
  debounce, so a controlplane that comes up and never converges is reported no
  sooner than one that stops later.

### thresholds

every threshold is a starting point, and `alerts.yml` says what each was
derived from so you can re-derive it for a fleet unlike the reference one. one
depends on a deployment setting and will be wrong if yours differs:
`KonfigFleetNotConverging`, against `DRIFT_INTERVAL`. `KonfigGitSyncStale` is
set against the git sync poll, which is a fixed two minutes (`gitSyncInterval`,
`internal/controlplane/gitsync/gitsync.go`). the hour is deliberately loose, so
it fires on a source that is stuck rather than one that missed a poll.

## the full series list

the in-app documentation (**documentation → running & modes**) lists every
series konfig serves, grouped by area. a test gates that list against the
exposition, so it cannot drift from what `/metrics` returns.

the files in this directory, this README included, are gated in one direction
only (`TestShippedDashboardQueriesRealMetrics`,
`internal/controlplane/metrics_docs_test.go`): they may not name a series
`/metrics` does not serve, because a panel on a missing series renders as
no-data, which reads the same as healthy, and a rule on one never fires. the
reverse is deliberately not gated. requiring a panel per series would make the
dashboard exhaustive rather than a starting point, so a new metric can go
unused here without failing anything. if you add one, add it here too, or
nobody will know it exists.
