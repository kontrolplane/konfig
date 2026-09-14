# contributing to konfig

thanks for your interest in improving konfig. this guide covers how to get set up, the standards we hold changes to, and how to propose them.

by participating you agree to abide by our [code of conduct](CODE_OF_CONDUCT.md).

## getting set up

konfig is a go workspace with a react client.

- **go 1.26+** for the controlplane, agent, and cli. `go.mod` pins the exact
  toolchain and ci reads it from there, so that is the version to match.
- **node 22** for the web client (`client/`), matching ci.
- **docker** with compose for the full stack and the e2e smoke test.

```sh
git clone https://github.com/kontrolplane/konfig.git
cd konfig
make stack.up      # full stack via Docker Compose
# or, without Docker:
make build         # → bin/controlplane, bin/agent, bin/konfig
```

`make` on its own lists every target.

see the quickstart in the [README](README.md) for a walkthrough.

## project layout

| path | what |
|------|------|
| `cmd/` | one `main.go` per binary, each a thin shim over `internal/` |
| `internal/controlplane` | orchestration api + nats handler |
| `internal/agent` | host agent that converges resources |
| `internal/cli` | cli |
| `internal/version` | build identity, shared by all three binaries |
| `internal/storage` | the postgres store, its migrations, and the in-memory fake tests use |
| `pkg/` | packages importable from outside the module (config, queries, handlers, types, …) |
| `client/` | react web ui |

the split between `cmd/` and `internal/` is deliberate: nothing can import a
`package main`, so code that lives there cannot be tested against a public
surface or reused by another binary. each `cmd/*/main.go` parses no flags and
holds no logic - it calls one `Run` and exits with what it returns.

## making a change

1. **open an issue first** for anything non-trivial, so we can agree on the approach before you invest time.
2. branch off `main`.
3. keep the change focused - one concern per pull request. match the surrounding code's style and comment density.
4. add or update tests for the behaviour you change.
5. update the README when you change user-facing behaviour.

## standards

before opening a pull request, make sure the checks ci runs pass locally:

```sh
make check         # go build, vet, test, gofmt + client typecheck, lint, build, test
make fmt           # rewrite go and client sources in place
```

`make test` runs the go tests alone when that is all you need.

guidelines:

- **tests** - non-trivial logic ships with a test. prefer small, standard-library tests over frameworks.
- **simplicity** - the smallest change that solves the problem. no speculative abstractions or configuration nobody asked for.
- **surgical diffs** - touch only what the change requires; don't reformat or refactor unrelated code.

## the configuration format is additive-only

konfig promises that a config repository which parses against one release parses against
every later release before the next major. someone else's repository is the thing that
breaks when this is broken, and they find out at converge time on a fleet, so the rule is
mechanical rather than a matter of care:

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
addition:

```sh
KONFIG_UPDATE_SCHEMA=1 go test ./pkg/config -run TestUpdateSchemaSnapshot
```

what the snapshot cannot see is a change in *meaning* with no change in shape - a field
that starts defaulting differently, an `ensure` that gains a value. those are judgement, and
they belong in the pull request description and in a note on the roadmap entry.

## commit and pull-request hygiene

- write clear, imperative commit messages (e.g. "add cron resource guard").
- describe *what* and *why* in the pull-request body, and link the issue.
- a green ci is required to merge.

## reporting bugs and requesting features

use the [issue templates](https://github.com/kontrolplane/konfig/issues/new/choose). for security issues, do **not** open a public issue - see [SECURITY.md](SECURITY.md).

## license

by contributing, you agree that your contributions are licensed under the project's [MIT license](LICENSE).
