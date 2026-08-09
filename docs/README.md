# konfig documentation

konfig keeps your servers configured the way you declare, and lets you run commands across many servers at once. Under the hood it's a Go controlplane, a small agent on each machine, and NATS carrying messages between them.

## Guides

| Guide | What it covers |
|-------|----------------|
| [Getting started](getting-started.md) | Run the stack, enrol an agent, apply your first config |
| [Architecture](architecture.md) | Components, transports, and how a converge flows end to end |
| [Configuration & resources](configuration.md) | HCL documents, every resource type, requisites, variables |
| [Profiles, values & modules](profiles-values-modules.md) | Fleet-wide targeting by facts, shared data, reusable bundles |
| [File store & git source](file-store.md) | Ship file content by reference, sync it from a git repo |
| [Secrets](secrets.md) | Seal a password into git and open it only at render time |
| [Events](events.md) | The fleet event stream, beacons, and reactors |
| [Orchestration](orchestration.md) | Ordered multi-agent workflows (migrate, then rolling-restart) |
| [Self-healing demo](demonstration.md) | Beacon → reactor → converge: a service crash healed hands-free |
| [CLI reference](cli.md) | The `konfig` command |
| [HTTP API reference](api.md) | Every endpoint, grouped by area |
| [Deployment & configuration](deployment.md) | Production setup, environment variables, auth |

## Where to start

- Never used konfig? Start with [Getting started](getting-started.md): it walks you from an empty setup to your first applied config.
- Ready to write config? Head to [Configuration & resources](configuration.md) for the HCL syntax and resource types.
- Managing more than one machine? Read [Profiles, values & modules](profiles-values-modules.md) to target and share config across a fleet.
- Going to production? Follow [Deployment](deployment.md) for setup, environment variables, and auth.

For the project roadmap, see [ROADMAP.md](../ROADMAP.md). To contribute, see [CONTRIBUTING.md](../CONTRIBUTING.md).
