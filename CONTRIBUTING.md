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
| `cmd/controlplane` | Orchestration API + NATS handler |
| `cmd/agent` | Host agent that converges resources |
| `cmd/konfig` | CLI |
| `pkg/` | Shared packages (config, storage, queries, handlers, types, …) |
| `client/` | React web UI |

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

## commit and pull-request hygiene

- Write clear, imperative commit messages (e.g. "add cron resource guard").
- Describe *what* and *why* in the pull-request body, and link the issue.
- A green CI is required to merge.

## reporting bugs and requesting features

Use the [issue templates](https://github.com/kontrolplane/konfig/issues/new/choose). For security issues, do **not** open a public issue - see [SECURITY.md](SECURITY.md).

## license

By contributing, you agree that your contributions are licensed under the project's [MIT License](LICENSE).
