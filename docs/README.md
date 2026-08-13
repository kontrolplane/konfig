# konfig documentation

konfig keeps your servers configured the way you declare, and lets you run commands across many servers at once. Under the hood it's a Go controlplane, a small agent on each machine, and NATS carrying messages between them.

## guides

| Guide | What it covers |
|-------|----------------|
| [getting started](getting-started.md) | Run the stack, enrol an agent, apply your first config |
| [architecture](architecture.md) | Components, transports, and how a converge flows end to end |
| [configuration & resources](configuration.md) | HCL documents, every resource type, requisites, variables |
| [profiles, values & modules](profiles-values-modules.md) | Fleet-wide targeting by facts, shared data, reusable bundles |
| [file store & git source](file-store.md) | Ship file content by reference, sync it from a git repo |
| [secrets](secrets.md) | Seal a password into git and open it only at render time |
| [events](events.md) | The fleet event stream, beacons, and reactors |
| [orchestration](orchestration.md) | Ordered multi-agent workflows (migrate, then rolling-restart) |
| [self-healing demo](demonstration.md) | Beacon → reactor → converge: a service crash healed hands-free |
| [cli reference](cli.md) | The `konfig` command |
| [http api reference](api.md) | Every endpoint, grouped by area |
| [deployment & configuration](deployment.md) | Production setup, environment variables, auth |

## where to start

- Never used konfig? Start with [getting started](getting-started.md): it walks you from an empty setup to your first applied config.
- Ready to write config? Head to [configuration & resources](configuration.md) for the HCL syntax and resource types.
- Managing more than one machine? Read [profiles, values & modules](profiles-values-modules.md) to target and share config across a fleet.
- Going to production? Follow [deployment](deployment.md) for setup, environment variables, and auth.

For the project roadmap, see [ROADMAP.md](../ROADMAP.md). To contribute, see [CONTRIBUTING.md](../CONTRIBUTING.md).
