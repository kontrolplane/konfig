# contributing to konfig

Thanks for your interest in improving konfig. This guide covers how to get set up, the standards we hold changes to, and how to propose them.

By participating you agree to abide by our [Code of Conduct](CODE_OF_CONDUCT.md).

## getting set up

konfig is a Go workspace with a React client.

- **Go 1.25+** for the controlplane, agent, and CLI.
- **Node 22** for the web client (`client/`), matching CI.
- **Docker** with Compose for the full stack and the e2e smoke test.

```sh
git clone https://github.com/kontrolplane/konfig.git
cd konfig
make stack.up      # full stack via Docker Compose
# or, without Docker:
make build         # → bin/controlplane, bin/agent, bin/konfig
```

`make` on its own lists every target.

See the quickstart in the [README](README.md) for a walkthrough.

## project layout

| Path | What |
|------|------|
| `cmd/` | One `main.go` per binary, each a thin shim over `internal/` |
| `internal/controlplane` | Orchestration API + NATS handler |
| `internal/agent` | Host agent that converges resources |
| `internal/cli` | CLI |
| `internal/version` | Build identity, shared by all three binaries |
| `internal/storage` | The postgres store, its migrations, and the in-memory fake tests use |
| `pkg/` | Packages importable from outside the module (config, queries, handlers, types, …) |
| `client/` | React web UI |

The split between `cmd/` and `internal/` is deliberate: nothing can import a
`package main`, so code that lives there cannot be tested against a public
surface or reused by another binary. Each `cmd/*/main.go` parses no flags and
holds no logic - it calls one `Run` and exits with what it returns.

## making a change

1. **Open an issue first** for anything non-trivial, so we can agree on the approach before you invest time.
2. Branch off `main`.
3. Keep the change focused - one concern per pull request. Match the surrounding code's style and comment density.
4. Add or update tests for the behaviour you change.
5. Update the README when you change user-facing behaviour.

## standards

Before opening a pull request, make sure the checks CI runs pass locally:

```sh
make check         # go build, vet, test, gofmt + client typecheck, lint, build, test
make fmt           # rewrite go and client sources in place
```

`make test` runs the Go tests alone when that is all you need.

Guidelines:

- **Tests** - non-trivial logic ships with a test. Prefer small, standard-library tests over frameworks.
- **Simplicity** - the smallest change that solves the problem. No speculative abstractions or configuration nobody asked for.
- **Surgical diffs** - touch only what the change requires; don't reformat or refactor unrelated code.

## the configuration format is additive-only

konfig promises that a config repository which parses against one release parses against
every later release before the next major. Someone else's repository is the thing that
breaks when this is broken, and they find out at converge time on a fleet, so the rule is
mechanical rather than a matter of care:

- **Adding** a block type, an attribute, or a nested block is fine.
- **Removing or renaming** one is a breaking change and waits for the next major.
- **Making an optional attribute required** is a removal in disguise: a document that
  omitted it used to parse and now does not.
- A **rename** is a removal plus an addition. If a name really has to change, accept both
  spellings until the next major, the way `types.UnmarshalStoredState` does for the JSON
  tags after that rename shipped without migrating either consumer.

`TestConfigFormatIsAdditiveOnly` enforces this against a snapshot of the HCL structs at
`pkg/config/testdata/schema.json`. It fails on a removal, and it also fails on an addition
so the snapshot cannot drift out of date and stop being a baseline. After an intentional
addition:

```sh
go test ./pkg/config -run TestUpdateSchemaSnapshot -update
```

What the snapshot cannot see is a change in *meaning* with no change in shape - a field
that starts defaulting differently, an `ensure` that gains a value. Those are judgement, and
they belong in the pull request description and in a note on the roadmap entry.

## commit and pull-request hygiene

- Write clear, imperative commit messages (e.g. "add cron resource guard").
- Describe *what* and *why* in the pull-request body, and link the issue.
- A green CI is required to merge.

## reporting bugs and requesting features

Use the [issue templates](https://github.com/kontrolplane/konfig/issues/new/choose). For security issues, do **not** open a public issue - see [SECURITY.md](SECURITY.md).

## license

By contributing, you agree that your contributions are licensed under the project's [MIT License](LICENSE).
