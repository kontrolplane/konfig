# konfig documentation

Configuration management and remote execution for fleets of machines: a Go controlplane, a small agent, and NATS between them.

## Guides

| Guide | What it covers |
|-------|----------------|
| [Getting started](getting-started.md) | Run the stack, enrol an agent, apply your first config |
| [Architecture](architecture.md) | Components, transports, and how a converge flows end to end |
| [Configuration & resources](configuration.md) | HCL documents, every resource type, requisites, variables |
| [Profiles, values & modules](profiles-values-modules.md) | Fleet-wide targeting by facts, shared data, reusable bundles |
| [File store & git source](file-store.md) | Ship file content by reference, sync it from a git repo |
| [Events](events.md) | The fleet event stream, beacons, and reactors |
| [Self-healing demo](demo.md) | Beacon → reactor → converge: a service crash healed hands-free |
| [CLI reference](cli.md) | The `konfig` command |
| [HTTP API reference](api.md) | Every endpoint, grouped by area |
| [Deployment & configuration](deployment.md) | Production setup, environment variables, auth |

## Quick links

- New here? Start with [Getting started](getting-started.md).
- Writing config? Jump to [Configuration & resources](configuration.md).
- Operating a fleet? See [Profiles, values & modules](profiles-values-modules.md).
- Running it in production? See [Deployment](deployment.md).

For the project roadmap, see [ROADMAP.md](../ROADMAP.md). To contribute, see [CONTRIBUTING.md](../CONTRIBUTING.md).
