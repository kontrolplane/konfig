# Orchestration

An **orchestration** is an ordered, multi-agent workflow: a list of steps that
run in sequence across different slices of the fleet. It's how you express
things a single fan-out can't — "migrate the database, *then* rolling-restart
the web tier."

Each **step** targets agents by a selector and runs one function against them —
the same execution vocabulary as [`konfig run`](cli.md#konfig-run---fact-kv-function-args)
(`ping`, `command`, `package`, `service`, `file`, `converge`). Under the hood a
step is just a fan-out job, so everything you know about jobs (batching, offline
handling, per-agent results) applies.

## How a run works

Running an orchestration produces an **orchestration run**. The engine:

1. Orders the steps by their `require` relationships (a required step runs first).
2. Runs each step as a job and waits for it to return before starting the next.
3. Gates each step: a step is **skipped** if any step it requires did not succeed.
4. Stops on the first failed step (**fail-fast**), unless that step is marked
   `continue_on_failure`.

A step **succeeds** only when every one of its targets returned successfully. An
offline target, or any agent whose task failed, fails the step.

## Steps

| Field | Meaning |
|-------|---------|
| `name` | Step name, unique within the orchestration; used in `require`. |
| `selector` | Which agents the step targets (same [selector](profiles-values-modules.md#selectors) as profiles). |
| `function` | What to run: `ping`, `command`, `package`, `service`, `file`, or `converge`. |
| `args` | Arguments for the function (e.g. `{ "command": "/opt/migrate.sh" }`). |
| `batch` | Optional rolling batch, e.g. `"25%"` or `"5"` — dispatch a wave, wait, then the next. |
| `require` | Names of steps that must succeed before this one runs. |
| `continue_on_failure` | If `true`, a failure here does not stop the run (dependents are still skipped). |

## Example

The classic deploy: migrate on the database hosts, then rolling-restart the web
tier a quarter at a time. `restart-web` requires `migrate-db`, so it only runs
once the migration succeeded fleet-wide.

```json
{
  "name": "deploy",
  "steps": [
    {
      "name": "migrate-db",
      "selector": { "requirements": [{ "fact": "role", "operator": "equals", "value": "db" }] },
      "function": "command",
      "args": { "command": "/opt/migrate.sh" }
    },
    {
      "name": "restart-web",
      "selector": { "requirements": [{ "fact": "role", "operator": "equals", "value": "web" }] },
      "function": "service",
      "args": { "name": "traefik", "ensure": "running" },
      "batch": "25%",
      "require": ["migrate-db"]
    }
  ]
}
```

## Running one

```sh
konfig orchestrations add -f deploy.json    # create from a JSON document
konfig orchestrations run deploy            # run it and follow each step live
konfig orchestrations runs                  # run history
konfig orchestrations runs <id>             # one run, with per-step results
```

`konfig orchestrations run` follows the run and prints each step as it resolves:

```
run 33c89905-… started
  migrate-db           succeeded (1/1)
  restart-web          succeeded (1/1)
run succeeded
```

Over the API it's `POST /orchestrations/{id}/run` (returns the run immediately;
the steps execute in the background) and `GET /orchestration-runs/{id}` to poll.
See the [API reference](api.md#orchestration-org-scoped).

Orchestrations are org-scoped and exist only in auth (postgres) mode, like
profiles and reactors.
