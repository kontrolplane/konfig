# Profiles, values & modules

Applying by agent id is a per-machine override. To manage a fleet, target agents by the **facts** they report.

## Facts

Every agent reports `hostname`, `os`, and `arch` automatically. Operators add custom facts: `role`, `env`, `datacenter`, …: two ways:

- The `AGENT_FACTS` environment variable: `role=web,env=prod`.
- An `/etc/konfig/facts` file, one `key=value` per line.

Built-in facts always win, so they cannot be spoofed. Facts become both the targeting input and the HCL variables a document interpolates (`${hostname}`, `${role}`).

## Profiles

A **profile** is a named configuration document with a **selector** that targets agents by their facts. At converge time the controlplane matches every profile's selector against each agent, renders and merges the matches in priority order, then layers the agent's manual `apply` on top.

```jsonc
// POST /profiles
{
  "name": "web servers",
  "priority": 10,
  "format": "hcl",
  "selector": {
    "requirements": [
      { "fact": "role", "operator": "equals", "value": "web" }
    ]
  },
  "document": "package \"traefik\" { ensure = \"present\" }"
}
```

### Selectors

A selector is a list of requirements; **all** must hold (an empty list targets every agent). Operators:

| Operator | Meaning |
|----------|---------|
| `equals` / `not_equals` | Exact match / mismatch |
| `matches` | Glob match (e.g. `web-*`) |
| `in` | Fact value is one of `values` |
| `exists` | The fact is present at all |

## Values

A **value** is org-scoped data targeted at agents by a selector, exactly like a profile: but instead of resources it carries a key/value `data` map. The merged data of every matching value (highest priority last) is exposed to config templates as `value.<key>`, keeping the data a machine renders with separate from the config itself.

```jsonc
// POST /values
{
  "name": "prod tuning",
  "priority": 10,
  "selector": { "requirements": [ { "fact": "env", "operator": "equals", "value": "prod" } ] },
  "data": { "workers": "8", "env": "prod" }
}
```

```hcl
file "traefik-config" {
  path    = "/etc/traefik/traefik.yml"
  content = "# workers: ${value.workers}\n"
}
```

## Modules

A **module** is a reusable, parameterised configuration document. A profile *includes* a module with argument values; the module renders with the agent's facts and `value`, plus a `params.<name>` map. Included modules expand before the profile's own document, so the profile can override what a module produced.

```jsonc
// POST /modules
{
  "name": "reverse-proxy",
  "format": "hcl",
  "parameters": [ { "name": "port", "default": "80" } ],
  "document": "file \"traefik-entry\" { path = \"/etc/traefik/entry.yml\"; content = \"port: ${params.port}\" }"
}
```

A profile includes it with arguments:

```jsonc
{
  "name": "edge",
  "selector": { "requirements": [] },
  "format": "hcl",
  "document": "",
  "includes": [ { "module": "reverse-proxy", "args": { "port": "443" } } ]
}
```

## Organisations

Profiles, values, modules, the file store, and git sources are all **org-scoped** and available only when authentication is enabled (see [Deployment](deployment.md)). An agent joins an organisation: and becomes eligible for its profiles: by enrolling with that organisation's **agent token** (shown on the org page). The global `AGENT_TOKEN` leaves an agent unassigned.
