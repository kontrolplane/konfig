## konfig

An infrastructure as code tool for configuration management. 

### architecture

`konfig` is an open-source configuration management platform engineered for scalable and robust infrastructure configuration. The architecture consists of two core components: the **controlplane** and the **agent**.

- **controlplane**: Written in Go, the controlplane serves as the central orchestration service. It manages desired state information, schedules and coordinates configuration tasks, issues commands, collects status reports, and provides administrative interfaces for operators. The controlplane is responsible for maintaining consistency and control across all managed nodes.

- **agent**: Also developed in Go, the agent runs on each target system to be managed. It receives instructions from the controlplane, applies configuration changes, monitors local system state, and reports status updates back to the controlplane.

- **database**: controlplane persists its state—including managed node information, configuration tasks, and status reports—in a dedicated database backend. This ensures reliable operation, auditability, and recovery in case of failures.

- **message bus**: Communication between the controlplane and agents is facilitated by a high-performance message bus, which is central to the system’s scalability and reliability. The message bus enables asynchronous, reliable, and scalable exchange of commands, events, and state information. This decoupled design supports horizontal scaling, operational resilience, and real-time management of large distributed infrastructures.

By utilizing Go’s strengths in performance and concurrency, Konfig delivers secure, efficient, and extensible configuration management suitable for both enterprise environments and open-source communities

### getting started

```sh
make up                        # starts controlplane, agent, client, nats, and postgres
curl localhost:10720/agents    # list registered agents
open http://localhost:5173     # web client (dashboard, agents, apply)
```

### applying configuration

Declarative resources are applied per agent via `POST /agents/{id}/apply?format=hcl|yaml`. The agent converges each resource idempotently: results report `changed` or `unchanged`.

HCL:

Three resource types are supported — `file`, `package`, and `service` — each converged idempotently (re-applying reports `unchanged`).

```hcl
file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig\n"
  mode    = "0644"
  owner   = "root"
  group   = "root"
}

package "nginx" {
  ensure = "present"   # or "absent"
}

service "nginx" {
  ensure = "running"   # or "stopped"
}
```

YAML with Jinja templating (familiar to salt-stack users). Agent facts — `hostname`, `os`, `arch`, plus `agent_id` and `name` — are available as template variables:

```yaml
{% set base = "/etc" %}
files:
  motd:
    path: {{ base }}/motd
    content: managed by konfig on {{ hostname }} ({{ os }}/{{ arch }})
packages:
  nginx:
    ensure: present
services:
  nginx:
    ensure: running
```

Packages are managed via the host's package manager (apk/apt/dnf/yum) and services via its init system (systemd/OpenRC/SysV), both auto-detected. Operator-supplied template variables can be passed alongside facts:

```sh
curl -X POST "localhost:10720/agents/<agent-id>/apply?format=hcl" --data-binary @config.hcl
curl -X POST "localhost:10720/agents/<agent-id>/apply?format=yaml&vars=%7B%22env%22%3A%22prod%22%7D" --data-binary @config.yaml
```

Applied configuration becomes the agent's **desired state**: it is persisted, re-issued whenever the agent reconnects, and re-converged periodically to repair drift. Inspect it via `GET /agents/{id}/state`, and the task history via `GET /agents/{id}/tasks`.

### profiles — targeting many agents by their facts

Applying by agent id is a per-machine override. To manage a fleet, define **profiles**: named configuration documents with a **selector** that targets agents by the facts they report. At converge time the controlplane matches every profile's selector against each agent's facts, renders and merges the matches (in priority order), then layers the agent's manual `apply` on top.

A profile's selector is a list of requirements (all must hold; an empty list targets every agent). Operators are written in full: `equals`, `not_equals`, `matches` (glob), `in`, `exists`.

```jsonc
// POST /profiles
{
  "name": "web servers",
  "priority": 10,
  "format": "hcl",
  "selector": { "requirements": [ { "fact": "role", "operator": "equals", "value": "web" } ] },
  "document": "package \"nginx\" { ensure = \"present\" }"
}
```

Agents report `hostname`/`os`/`arch` automatically; operators add their own facts (e.g. `role`, `env`) via the `AGENT_FACTS` env (`role=web,env=prod`) or a `/etc/konfig/facts` file. An agent joins an organisation — and so becomes eligible for its profiles — by enrolling with that organisation's **agent token** (shown on the org page); the global `AGENT_TOKEN` leaves it unassigned.

### requisites — ordering and change-triggered actions

Resources reference each other by id (`<type>.<name>`) to order a converge and react to change. `require` runs a resource after its dependency (and skips it if the dependency failed); `watch` additionally restarts a service when a watched resource changed; `onchanges` runs a resource only when a named resource changed. A converge is dispatched as a single ordered **state run**, and its result is a per-resource report (`file.nginx-conf: changed`, `service.nginx: restarted (watch)`).

```hcl
package "nginx" { ensure = "present" }
file "nginx-conf" {
  path    = "/etc/nginx/nginx.conf"
  content = "worker_processes {{ value.workers }};"
  require = ["package.nginx"]
}
service "nginx" {
  ensure = "running"
  watch  = ["file.nginx-conf"]   # restart nginx when its config changed
}
```

### value, modules, and dry-run

**Value** is org-scoped data targeted at agents by a selector (like a profile); the merged data of the matching values is exposed to config templates as `value.<key>`, so config stays separate from the values a machine renders with. Both HCL and YAML documents are Jinja-rendered.

**Modules** are reusable, parameterised config documents; a profile includes a module with argument values, and the module renders with the agent's facts + value plus a `params.<name>` map. Included modules expand before the profile's own document.

**Dry-run** previews a converge without writing: `POST /agents/{id}/test` (one agent) or `POST /profiles/{id}/test` (every matching online agent) dispatch a state run in test mode whose report says what *would* change.

One-off commands remain available via `POST /agents/{id}/tasks` with `{"task_type": "shell", "payload": {"command": "..."}}`, and task status via `GET /tasks/{id}`.
