# monitoring konfig

The controlplane serves Prometheus text at `/metrics`. The endpoint is public,
like `/health` — a scraper has no session — so it reports deployment-wide counts
only: never an organisation id, a repo url, an agent id or a resource name.

What is here is the answer to "is konfig healthy" for somebody who did not write
the metrics.

| file             | what it is                                                      |
| ---------------- | --------------------------------------------------------------- |
| `dashboard.json` | a Grafana dashboard over every series `/metrics` serves          |
| `alerts.yml`     | the three alerts worth paging on, in Prometheus rule format      |

## scrape it

```yaml
# prometheus.yml
scrape_configs:
  - job_name: konfig
    static_configs:
      - targets: ['controlplane:10720']

rule_files:
  - alerts.yml
```

## import the dashboard

Grafana → Dashboards → New → Import → upload `dashboard.json`, then pick your
Prometheus datasource when it asks. The dashboard takes the datasource as a
variable rather than hard-coding a uid, so it works on any stack without
editing.

Provisioned instead of imported:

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

The top strip is the whole answer. Everything below it explains a bad answer.

- **controlplane** / **nats** — serving, and able to reach agents. These are
  different questions: a controlplane with a dead bus answers `/health`
  perfectly while no task reaches any host.
- **git sync age** — how stale the commit the fleet is converging on is. This
  one fails quietly: nothing errors, no host reports a problem, and the fleet
  keeps applying last week's configuration.
- **dispatch failures** — work that never left the controlplane.
- **agents online / offline** — offline and unreachable are counted together,
  because both are hosts a fan-out will not reach.

Two panels below deserve a note, because their obvious reading is wrong:

- **resources converged** — a fleet at rest is almost entirely `unchanged`.
  A rising `changed` with no deploy behind it is drift being corrected, which is
  konfig working, and also worth knowing about.
- **drift sweeps** — a sweep is paced across the drift interval *by design*, so
  a long sweep is not a slow one. Watch it change, not its absolute value.

## the three alerts

Everything else konfig exposes is worth a graph and not a page: it explains an
outage once you are looking, but it does not tell you to look. These three do,
and each covers a failure that is invisible in every other number:

| alert                       | fires when                              | means                                             |
| --------------------------- | --------------------------------------- | ------------------------------------------------- |
| `KonfigNatsDisconnected`    | `konfig_nats_connected == 0` for 5m     | no task reaches any agent                          |
| `KonfigGitSyncStale`        | sync age > 1h for 15m                   | the fleet is converging on a stale commit          |
| `KonfigTaskDispatchFailing` | dispatch failures rising for 10m        | work is not reaching hosts                         |

Thresholds are a starting point, not a recommendation: the git-sync hour is
deliberately loose so it fires on a source that is stuck rather than one that
missed a poll. Tighten it once you know your own sync interval.

## the full series list

The in-app documentation (**documentation → running & modes**) lists every
series konfig serves, grouped by the four things a controlplane does. That list
is gated by a test against the exposition itself, so it cannot drift from what
`/metrics` actually returns.
