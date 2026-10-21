# contributing to konfig

thanks for your interest in improving konfig. this guide covers getting set up, the checks a change has to pass, and how to propose it.

by participating you agree to abide by our [code of conduct](CODE_OF_CONDUCT.md).

## getting set up

konfig is a single go module (controlplane, agent, cli) with a react console in `client/`. you need:

- **go 1.26 or later.** `go.mod` pins the toolchain to `go1.26.6`, and ci reads
  it from there. a newer go downloads that toolchain on first use unless you
  have set `GOTOOLCHAIN=local`.
- **node 22** and npm, for the console. ci runs node 22.
- **docker** with compose, for the full stack (`make stack.up`), the
  database-backed tests (`make test.db`) and the benchmark (`make bench`).
  `make check` does not need it.

from a fresh clone to a passing local check:

```sh
git clone https://github.com/kontrolplane/konfig.git
cd konfig
make check         # installs client/node_modules on first run, then runs the checks below
```

to run konfig itself:

```sh
make stack.up      # full stack via docker compose, seeded example org (admin/admin)
make build         # or, without docker: bin/controlplane, bin/agent, bin/konfig
```

`make` on its own lists the targets. the [README](README.md) quickstart walks through the running stack.

## project layout

| path | what |
|------|------|
| `cmd/` | one `main.go` per binary (controlplane, agent, konfig, console), each a thin shim over `internal/`. `cmd/benchmark` is the fan-out benchmark harness behind `make bench` |
| `internal/controlplane` | orchestration api + nats handler |
| `internal/agent` | host agent that converges resources |
| `internal/cli` | the `konfig` cli |
| `internal/console` | serves the built console bundle |
| `internal/version` | build identity, shared by every binary |
| `internal/storage` | the postgres store, its migrations, and the in-memory fake tests use |
| `internal/testdb`, `internal/testrepo` | test helpers: a migrated postgres, a throwaway git repo |
| `internal/tools` | build tooling (`tsfix`, used by `make types`) |
| `pkg/` | packages importable from outside the module (config, queries, handlers, types, …) |
| `client/` | react web console |

the split between `cmd/` and `internal/` is deliberate: nothing can import a
`package main`, so code that lives there cannot be tested against a public
surface or reused by another binary. each shim in `cmd/` parses no flags and
holds no logic: it calls one `Run` and exits with what it returns.

## making a change

1. **open an issue first** for anything non-trivial, so we can agree on the approach before you invest time.
2. branch off `main`.
3. keep the change focused: one concern per pull request. match the surrounding code's style and comment density.
4. add or update tests for the behaviour you change.
5. update the README or `docs/` when you change user-facing behaviour.

## checks

run these before opening a pull request:

```sh
make fmt           # rewrite go and client sources in place
make check         # the ci checks that need no containers
make test.db       # go test -race against a throwaway postgres and nats (needs docker)
```

`make check` runs, in order: `go vet`, `gofmt`, `go build`, `go test`, the
generated-types staleness check, then `prettier --check`, `tsc`, `eslint`,
`vite build` and `vitest` in `client/`. it fails on unformatted files rather
than fixing them; `make fmt` is the target that edits.

a plain `go test ./...` (and so `make check`) skips every database-backed test
without failing, because they need `KONFIG_TEST_DATABASE_URL`. `make test.db`
sets it up and is the closest local match to ci's test job. `make test` runs
`go vet` and `go test` alone when that is all you need.

some changes need one more step:

- **changed a type in `pkg/types`:** run `make types` and commit
  `client/src/lib/api/generated.ts`. ci fails if it is stale.
- **changed `packaging/nats/nats.conf` or `pkg/messagebus`:** the broker
  authorization test skips unless `KONFIG_TEST_AUTHZ_NATS_URL` points at a
  broker running that config. the comment above
  `TestBrokerPermissionsRefuseWhatTheyClaimTo` in
  `pkg/messagebus/authorization_test.go` has the commands.
- **changed dependencies:** `make audit` runs govulncheck and `npm audit` the
  way the dependency-security workflow does.
- **changed the cli or `.github/actions/config-check`:** ci runs the action's
  local tier against `internal/cli/testdata/repo`. the same thing locally:
  `go run ./cmd/konfig fmt -d internal/cli/testdata/repo -check` and
  `go run ./cmd/konfig validate -d internal/cli/testdata/repo`.

ci also runs a compose end-to-end smoke test and the fan-out benchmark
(`make bench` with thresholds), and lints workflow files with actionlint. those
have no local shortcut beyond `make stack.up` and `make bench`.

guidelines:

- **tests**: non-trivial logic ships with a test. prefer small, standard-library tests over frameworks.
- **simplicity**: the smallest change that solves the problem. no speculative abstractions or configuration nobody asked for.
- **surgical diffs**: touch only what the change requires; don't reformat or refactor unrelated code.

## the configuration format is additive-only

konfig promises that a config repository which parses against one release parses against
every later release before the next major. when this breaks, the person who finds out is
someone else, at converge time on their fleet, so the rule is mechanical rather than a
matter of care:

- **adding** a block type, an attribute, or a nested block is fine.
- **removing or renaming** one is a breaking change and waits for the next major.
- **making an optional attribute required** is a removal in disguise: a document that
  omitted it used to parse and now does not.
- a **rename** is a removal plus an addition. if a name really has to change, accept both
  spellings until the next major, the way `types.UnmarshalStoredState` does for the json
  tags after that rename shipped without migrating either consumer.

`TestConfigFormatIsAdditiveOnly` enforces this against a snapshot of the hcl structs at
`pkg/config/testdata/schema.json`. it fails on a removal, and it also fails on an addition
so the snapshot cannot drift out of date and stop being a baseline. after an intentional
addition, regenerate the snapshot and commit it:

```sh
KONFIG_UPDATE_SCHEMA=1 go test ./pkg/config -run TestUpdateSchemaSnapshot
```

the snapshot cannot see a change in *meaning* with no change in shape, such as a field
that starts defaulting differently or an `ensure` that gains a value. those are judgement
calls; describe them in the pull request.

## commits and pull requests

- write clear, imperative commit messages (e.g. "add cron resource guard").
- describe *what* and *why* in the pull request body, and link the issue.
- ci must be green before a pull request is merged.

## reporting bugs and requesting features

use the [issue templates](https://github.com/kontrolplane/konfig/issues/new/choose). for security issues, do **not** open a public issue; see [SECURITY.md](SECURITY.md).

## license

by contributing, you agree that your contributions are licensed under the project's [MIT license](LICENSE).
