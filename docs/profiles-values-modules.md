# Profiles, values & modules

Applying config by agent id configures one machine at a time. To configure a whole fleet at once, you target agents by the **facts** they report.

## The three core ideas

This page is about applying config to many machines at once. Three concepts make that possible:

- **fact**: something an agent reports about itself. Some are automatic (`hostname`, `os`), some you set yourself (a role like `role=web`). *Why:* facts are how you label and group machines.
- **selector**: a rule that picks agents by their facts (e.g. "all agents where `role` = `web`"). *Why:* a selector lets you address a group without naming each machine.
- **profile**: a config document plus a selector. The config applies to every agent the selector matches. *Why:* this is how you configure a whole group at once.

Two more concepts build on top:

- **value**: shared data (key/values) targeted by a selector and exposed to your config as `value.<key>`. *Why:* so you don't hard-code the same thing in many places.
- **module**: a reusable, parameterised config bundle a profile can include with arguments (`params.<name>`). *Why:* so you write common config once and reuse it.

The flow in one line: you label agents with a fact (`role=web`) → a profile's selector (`role equals web`) matches those agents → the profile's config applies to each of them.

## Managed in git

Profiles, values, and modules are declared in a **git source**: a `konfig.hcl` manifest at the root of a repo the org points at (`konfig git-source set …`). The controlplane reconciles the org to match that repo on every sync — creating, updating, and deleting to match. They are **read-only** over the API and web UI; git is the single source of truth. See [File store & git source](file-store.md#git-source-config-as-code) for the repo layout and sync behaviour, and [kontrolplane/konfig-state](https://github.com/kontrolplane/konfig-state) for a copyable example.

The blocks below show the manifest syntax. A profile's (and module's) `document` is a path to another `.hcl` file in the repo whose body is the config; `requirement`, `include`, and `parameter` are nested blocks.

## Facts

A **fact** is something an agent reports about itself.

Every agent reports a set of facts automatically: `hostname`, `os`, `arch`, `cpus`, `distro`, `distro_version`, `kernel`, and the detected `package_manager` and `init` system. Operators add custom facts: `role`, `env`, `datacenter`, …. There are two ways to set them:

- The `AGENT_FACTS` environment variable: `role=web,env=prod`.
- An `/etc/konfig/facts` file, one `key=value` per line.

Built-in facts always win, so they cannot be spoofed. Facts do two jobs: they are the input selectors target on, and they are HCL variables a document can interpolate (`${hostname}`, `${role}`).

## Profiles

A **profile** is a named configuration document with a **selector** that targets agents by their facts. When a profile's selector matches an agent, the profile's config applies to that agent.

At converge time the controlplane matches every profile's selector against each agent, renders and merges the matches in priority order, then layers the agent's manual `apply` on top.

```hcl
# konfig.hcl
profile "web-servers" {
  priority = 10
  document = "profiles/web.hcl"        # a file in the repo; its body is the config
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }
}
```

```hcl
# profiles/web.hcl — the profile's document
package "traefik" { ensure = "present" }
```

### Selectors

A **selector** is a list of requirements. **All** of them must hold for an agent to match. An empty list targets every agent.

Operators:

| Operator | Meaning |
|----------|---------|
| `equals` / `not_equals` | Exact match / mismatch |
| `matches` | Glob match (e.g. `web-*`) |
| `in` | Fact value is one of `values` |
| `exists` | The fact is present at all |

## Values

A **value** is org-scoped data targeted at agents by a selector, exactly like a profile. The difference: instead of resources, it carries a key/value `data` map.

Every value whose selector matches an agent is merged together (highest priority last). The merged result is exposed to that agent's config templates as `value.<key>`. This keeps the data a machine renders with separate from the config itself, so you don't repeat the same values across many documents.

```hcl
# konfig.hcl
value "prod-tuning" {
  priority = 10
  data     = { workers = "8", env = "prod" }
  requirement {
    fact     = "env"
    operator = "equals"
    value    = "prod"
  }
}
```

```hcl
file "traefik-config" {
  path    = "/etc/traefik/traefik.yml"
  content = "# workers: ${value.workers}\n"
}
```

## Modules

A **module** is a reusable, parameterised configuration document: common config you write once and reuse.

A profile *includes* a module and passes it argument values. The module then renders with the agent's facts and `value`, plus a `params.<name>` map holding those arguments. Included modules expand before the profile's own document, so the profile can override what a module produced.

```hcl
# konfig.hcl
module "reverse-proxy" {
  document = "modules/reverse-proxy.hcl"
  parameter "port" {
    default = "80"
  }
}
```

```hcl
# modules/reverse-proxy.hcl — the module's document
file "traefik-entry" {
  path    = "/etc/traefik/entry.yml"
  content = "port: ${params.port}\n"
}
```

A profile includes it with arguments (an `include` block per module):

```hcl
# konfig.hcl
profile "edge" {
  document = "profiles/edge.hcl"
  include "reverse-proxy" {
    args = { port = "443" }
  }
}
```

## Organisations

Profiles, values, modules, the file store, and git sources are all **org-scoped**. They are available only when authentication is enabled (see [Deployment](deployment.md)).

An agent joins an organisation, and becomes eligible for its profiles, by enrolling with that organisation's **agent token** (shown on the org page). The global `AGENT_TOKEN` leaves an agent unassigned.
