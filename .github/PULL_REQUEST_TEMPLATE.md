<!-- thanks for contributing to konfig. see CONTRIBUTING.md; keep the change to one concern. -->

## what and why

<!-- what does this change do, and why? link the issue it addresses. -->

closes #

## how it was tested

<!-- unit tests, manual steps, e2e: what did you run to convince yourself it works? -->

## checklist

- [ ] tests added or updated for the changed behaviour
- [ ] user-facing changes are documented (README or `docs/`)
- [ ] `make check` passes (go vet, gofmt, build, tests; client prettier, typecheck, eslint, build, vitest)
- [ ] `make test.db` passes, if the change touches storage, queries, handlers or the controlplane
- [ ] `make types` was run and `generated.ts` committed, if `pkg/types` changed
- [ ] if the config format changed: the change is additive only and `pkg/config/testdata/schema.json` is regenerated
- [ ] the change is focused and free of unrelated refactors
