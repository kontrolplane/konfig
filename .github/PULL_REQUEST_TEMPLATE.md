<!--
Thanks for contributing to konfig! Please read CONTRIBUTING.md if you haven't. Keep the change focused on one concern. -->

## what and why

<!-- What does this change do, and why? Link the issue it addresses. -->

closes #

## how it was tested

<!-- Unit tests, manual steps, e2e: what did you run to convince yourself it works? -->

## checklist

- [ ] tests added or updated for the changed behaviour
- [ ] user-facing changes are described where a reader will find them
- [ ] `go build ./... && go vet ./... && go test ./...` pass
- [ ] `gofmt -l pkg cmd` is empty
- [ ] client checks pass (if `client/` changed): `typecheck`, `lint`, `build`
- [ ] the change is focused and free of unrelated refactors
