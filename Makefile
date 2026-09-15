.DEFAULT_GOAL := help

.PHONY: help build test test.db audit fmt check \
        stack.up stack.up.github stack.down stack.reset \
        dev.controlplane dev.agent \
        bench env

# Stamped into `konfig version` so a bug report can say which binary it came
# from. Overridable (VERSION=v1.0.0 make build) for a release build; a checkout
# without tags or git still builds, it just reports less. `go install` and
# `go run` set none of this and fall back to the embedded build info instead.
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT  ?= $(shell git rev-parse --short HEAD 2>/dev/null)
DATE    ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)

# One stamp target for all three binaries: they share internal/version rather
# than each declaring its own main.buildVersion. A -X against a path that does
# not exist is silently ignored by the linker, so if this path ever drifts from
# the package, the binaries report "dev" instead of failing the build - which is
# what internal/version's tests exist to catch.
VERSION_PKG = github.com/kontrolplane/konfig/internal/version

LDFLAGS = -X $(VERSION_PKG).buildVersion=$(VERSION) \
          -X $(VERSION_PKG).buildCommit=$(COMMIT) \
          -X $(VERSION_PKG).buildDate=$(DATE)

# The same stamp for the console, which vite reads in vite.config.ts. The console
# and the controlplane are deployed separately and can drift apart, and the
# symptom of that drift is not an error - the console asks for a field the older
# controlplane does not send, gets undefined, and renders it - so both sides have
# to be able to name their build for the console to compare them. An unstamped
# build reports "dev", which the comparison reads as "nothing to compare" rather
# than warning on every load of a development stack.
CLIENT_BUILD_ENV = KONFIG_VERSION=$(VERSION) KONFIG_COMMIT=$(COMMIT) KONFIG_DATE=$(DATE)

help:
	@awk 'BEGIN { FS = ":.*##" } \
		/^##@/ { printf "\n"; next } \
		/^[a-zA-Z0-9._-]+:.*##/ { printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2 } \
		END { printf "\n" }' $(MAKEFILE_LIST)

##@ code

build: ## build controlplane, agent and konfig into bin/
	go build -ldflags "$(LDFLAGS)" -o bin/controlplane ./cmd/controlplane
	go build -ldflags "$(LDFLAGS)" -o bin/agent ./cmd/agent
	go build -ldflags "$(LDFLAGS)" -o bin/konfig ./cmd/konfig

test: ## go vet + go test ./...
	go vet ./...
	go test ./...

fmt: ## rewrite go and client sources in place
	gofmt -w pkg cmd internal examples
	@$(MAKE) --no-print-directory client.deps
	npm --prefix client run format

# What CI runs, minus the parts that need containers. Formatting is verified here
# rather than rewritten: `make fmt` is the one that edits files. That was true of
# the Go half only until the client's `format:check` was added below - the client
# tree was formatted as a side effect of `make types` running `prettier --write .`
# to normalise one generated file, which meant unformatted sources were silently
# repaired by a *check* rather than reported, and nothing failed when they were
# committed.
#
# The cheap checks come first, so a missing `make fmt` costs seconds rather than
# a full test run.
#
# This target used to claim "a green `make check` means a green pipeline", and it
# did not: CI additionally runs the suite with -race, against a real postgres and
# two NATS brokers, and runs govulncheck and `npm audit`. Those are listed at the
# end so the gap is visible rather than implied away - `make test.db` closes the
# database half, and `make audit` the dependency half.
check: ## run the checks ci runs that need no containers
	go vet ./...
	@test -z "$$(gofmt -l pkg cmd internal examples)" || { 		echo 'gofmt: run `make fmt`. these files need it:'; 		gofmt -l pkg cmd internal examples; 		gofmt -d $$(gofmt -l pkg cmd internal examples); 		exit 1; }
	go build ./...
	go test ./...
	@$(MAKE) --no-print-directory client.deps
	@$(MAKE) --no-print-directory types.check
	@npm --prefix client run format:check >/dev/null || { \
		echo 'prettier: run `make fmt`. these files need it:'; \
		npm --prefix client run format:check; \
		exit 1; }
	npm --prefix client run typecheck
	npm --prefix client run lint
	$(CLIENT_BUILD_ENV) npm --prefix client run build
	npm --prefix client test
	@echo
	@echo 'check passed. ci additionally runs, and this does not:'
	@echo '  make test.db   the suite with -race against a real postgres and nats'
	@echo '                 (without it, the database-backed tests skip silently)'
	@echo '  make audit     govulncheck and npm audit'

# The tests CI runs and a bare `go test` does not.
#
# internal/testdb.Open skips rather than fails when KONFIG_TEST_DATABASE_URL is
# unset - deliberately, so a checkout with no postgres can still run the rest -
# which means a local `go test ./...` is green having executed none of the
# storage, queries, handlers or controlplane integration tests. CI sets it, so
# that whole set is a local-green/CI-red gap with no on-ramp. This is the on-ramp.
#
# Throwaway containers on non-default ports, so a running `make stack.up` and any
# local postgres are both left alone. Nothing is seeded: the tests apply the
# migrations themselves, so a fresh container is the correct starting state.
# The database and broker konfig is developed, tested and benchmarked against.
#
# One declaration, because the three used to disagree: compose deployed
# postgres:17.6 while `make bench` measured postgres:16-alpine, so the published
# fan-out numbers described a database a major version behind the one they were
# quoted about. Keep these in step with compose.yaml.
PG_IMAGE ?= postgres:17.6
NATS_IMAGE ?= nats:2.14.6

PG_TEST_PORT   ?= 45433
NATS_TEST_PORT ?= 44222

test.db: ## go test -race against a throwaway postgres and nats, as ci runs it
	@command -v docker >/dev/null || { echo 'test.db needs docker: it starts a throwaway postgres and nats'; exit 1; }
	@docker rm -f konfig-test-pg konfig-test-nats >/dev/null 2>&1 || true
	@bash -ec ' 	docker run -d --rm --name konfig-test-pg 	  -e POSTGRES_USER=konfig -e POSTGRES_PASSWORD=konfig -e POSTGRES_DB=konfig 	  -p $(PG_TEST_PORT):5432 $(PG_IMAGE) >/dev/null; 	docker run -d --rm --name konfig-test-nats -p $(NATS_TEST_PORT):4222 $(NATS_IMAGE) -js >/dev/null; 	trap "docker rm -f konfig-test-pg konfig-test-nats >/dev/null 2>&1 || true" EXIT; 	for i in $$(seq 1 60); do docker exec konfig-test-pg pg_isready -q -U konfig 2>/dev/null && break; sleep 0.5; done; 	docker exec konfig-test-pg pg_isready -q -U konfig || { echo "the test postgres never became ready"; exit 1; }; 	KONFIG_TEST_DATABASE_URL="postgres://konfig:konfig@localhost:$(PG_TEST_PORT)/konfig?sslmode=disable" 	KONFIG_TEST_NATS_URL="nats://localhost:$(NATS_TEST_PORT)" 	  go test -race ./...'

audit: ## govulncheck and npm audit, as the security workflow runs them
	go run golang.org/x/vuln/cmd/govulncheck@latest ./...
	@$(MAKE) --no-print-directory client.deps
	cd client && npm audit --omit=dev --audit-level=high

.PHONY: client.deps types types.check
client.deps:
	@test -d client/node_modules || npm --prefix client ci

# The one file tygo owns. Named once so the generator, the formatter and the
# staleness check cannot drift apart, and so nothing below has to spell the
# path into a shell fragment by hand. Twice, because prettier resolves
# .prettierignore against its working directory, so it has to be run from
# client/ and handed a path relative to it.
GENERATED_TS     = client/src/lib/api/generated.ts
GENERATED_TS_REL = src/lib/api/generated.ts

# The binary, not `npx prettier`: npx falls back to fetching a package from the
# registry when the local one is missing, which in CI turns a broken install
# into a silent download of some other prettier version. `npm --prefix client
# exec` is not an option either - it does not change the working directory, so
# the path resolves against the repo root, prettier matches no file, and it
# exits 0 having formatted nothing.
PRETTIER = ./node_modules/.bin/prettier --write

# The console's domain types come from pkg/types rather than being kept in step
# with it by hand. tygo is pinned as a module tool dependency, so this needs no
# separate install and CI runs the same version.
#
# tsfix is not optional polish: tygo renders a Go string enum as `= string` and
# an embedded struct as a nested property, and both are wrong for the wire shape
# the API actually sends. See internal/tools/tsfix.
#
# Prettier is run over the generated file alone, not the tree: tygo's output has
# to match what a formatted checkout holds or types.check sees a diff, but
# normalising one file is no reason to rewrite every other source in client/.
# `make fmt` is the target that formats the tree.
types: client.deps ## regenerate client types from pkg/types
	go tool tygo generate
	go run ./internal/tools/tsfix $(GENERATED_TS)
	cd client && $(PRETTIER) $(GENERATED_TS_REL) >/dev/null

# Fails when the checked-in file is not what pkg/types currently generates,
# which is the whole point: a changed Go type that nobody regenerated for is a
# console reading a field the server stopped sending, and that is a silent
# failure at runtime rather than a loud one at build time.
#
# client.deps is a prerequisite rather than an assumption. Without it a fresh
# clone has no prettier, the formatting step is skipped, and the check fails
# with a several-hundred-line whitespace diff for a file that is perfectly
# current - which trains everyone to disbelieve this target.
#
# It also puts the file back. A *check* that leaves the tree dirty makes the
# next `git status` lie about what the working copy contains, and the failure
# message is the fix anyway: the bytes generated here are exactly what `make
# types` would commit, so keeping them buys nothing and costs a confused diff.
types.check: client.deps ## fail if the generated client types are stale
	@bash -ec 'committed=$$(mktemp); \
		cp $(GENERATED_TS) "$$committed"; \
		trap '"'"'cp "$$committed" $(GENERATED_TS); rm -f "$$committed"'"'"' EXIT INT TERM; \
		go tool tygo generate; \
		go run ./internal/tools/tsfix $(GENERATED_TS) >/dev/null; \
		(cd client && $(PRETTIER) $(GENERATED_TS_REL) >/dev/null); \
		if cmp -s $(GENERATED_TS) "$$committed"; then exit 0; fi; \
		diff -u -L "committed $(GENERATED_TS)" -L "generated from pkg/types" \
		  "$$committed" $(GENERATED_TS) || true; \
		echo; \
		echo "client types are stale: $(GENERATED_TS) is not what pkg/types"; \
		echo "currently generates. Above: committed (-) vs generated (+)."; \
		echo; \
		echo "    make types && git add $(GENERATED_TS)"; \
		echo; \
		exit 1'

.PHONY: brand.sync brand.check
# The brand's logo is authored in kontrolplane/assets and generated from
# tokens/ there. It is vendored into client/src/brand rather than installed,
# because @kontrolplane/brand is not published yet and the console's docker
# build has no access to a sibling checkout. Every file under client/src/brand
# carries the generating build's "GENERATED - do not edit" header; the one here
# is brand.check, which fails when the vendored bytes stop matching what assets
# currently produces. Same idea as types.check above.
#
# Only the logo and the favicon set are vendored. The brand also ships
# typefaces, which this console does not use - it keeps the stock font stack -
# so syncing them would vendor ~80KB of woff2 that nothing imports.
#
# When the package is published this collapses to a dependency: delete
# client/src/brand, point the import specifiers at @kontrolplane/brand, and
# drop these targets.
ASSETS ?= ../assets
# favicon.svg is deliberately not in this list: this console drops the brand's
# navy plate and draws the mark white on transparent, which is a local decision
# and would be overwritten on every sync. The png/ico set still comes from the
# brand, so the two disagree by design - see client/src/brand/favicon/favicon.svg.
BRAND_FILES := logo

brand.sync: ## regenerate client/src/brand from the assets repo
	@test -d $(ASSETS) || { echo 'assets checkout not found at $(ASSETS); set ASSETS=/path/to/assets'; exit 1; }
	$(MAKE) -C $(ASSETS) build
	@cp client/src/brand/favicon/favicon.svg /tmp/konfig-favicon.svg
	@rm -rf client/src/brand && mkdir -p client/src/brand/favicon
	@cp /tmp/konfig-favicon.svg client/src/brand/favicon/favicon.svg
	@cd $(ASSETS)/packages/brand/dist && cp -R $(BRAND_FILES) $(CURDIR)/client/src/brand/
	@cd $(ASSETS)/packages/brand/dist/favicon && \
		find . -type f ! -name favicon.svg -exec cp {} $(CURDIR)/client/src/brand/favicon/ \;
	@echo 'client/src/brand is up to date with $(ASSETS)'

brand.check: ## fail if the vendored brand is stale
	@$(MAKE) --no-print-directory brand.sync >/dev/null
	@git diff --quiet -- client/src/brand || { \
		echo 'the vendored brand is stale: run `make brand.sync` and commit the result'; \
		git --no-pager diff --stat -- client/src/brand; \
		exit 1; }

##@ stack

# The batteries-included stack: seeds an example organisation with a
# username/password owner (admin / admin) and enrols the agents into it.
stack.up: env ## full stack, seeded example org (admin/admin)
	docker compose --profile example up --build

# The same stack, signed into with github and nothing else. No example
# organisation is seeded and username/password login is off, so the organisation
# your first github sign-in creates is the only one: it claims
# AGENT_ENROLMENT_TOKEN, and the agents (carrying the same value) enrol into it
# on their next heartbeat. Needs a github OAuth app (GITHUB_CLIENT_ID /
# GITHUB_CLIENT_SECRET) and AGENT_ENROLMENT_TOKEN, both in .env.
stack.up.github: env ## full stack, github sign-in only
	@grep -qE '^AGENT_ENROLMENT_TOKEN=.+' .env || { \
		echo 'set AGENT_ENROLMENT_TOKEN=<a value of your own> in .env first:'; \
		echo '  the organisation your first github sign-in creates claims it, and the agents enrol into that organisation.'; \
		exit 1; }
	@grep -qE '^GITHUB_CLIENT_ID=.+' .env || { echo 'set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in .env first'; exit 1; }
	BASIC_AUTH_USER= BASIC_AUTH_PASSWORD= docker compose up --build -d

# Stops both variants; add `-v` yourself to drop the database volume.
stack.down: ## stop the stack
	docker compose --profile example down

##@ develop

dev.controlplane: ## run the controlplane from source
	go run ./cmd/controlplane

dev.agent: ## run the agent from source
	go run ./cmd/agent

##@ tools

# Fan-out benchmark (roadmap "quick" pillar): an ephemeral NATS + postgres +
# controlplane on non-default ports (so a running compose stack is untouched),
# then cmd/benchmark drives simulated agents against it. Pass thresholds via
# BENCH_FLAGS="-max-first 500ms -max-complete 3s" to make it fail on regression,
# which is what CI passes. Both ping and converge are gated: converge renders
# per-agent state and reads config through the database on the way, so it is
# both the slower measurement and the likelier place for a regression to show.
#
# There used to be a second, faster variant against the in-memory store: the
# fan-out with nothing else in the way. It measured a configuration nobody
# deployed, as its own comment conceded, and it is gone with the mode it
# measured. What is left is the one people actually run: every dispatch writes a
# task row and every converge reads config through the database, which are
# exactly the costs the drift-check and paging work is about.
#
# The same benchmark against the configuration people actually run: postgres, so
# every dispatch writes a task row and every converge reads config through the
# database. Those are exactly the costs the drift-check and paging work is
# about, so a benchmark that never touches them cannot catch a regression in
# them - which is why the published numbers should carry both.
#
# BENCH_DATABASE_URL points at a throwaway database; the target starts its own
# postgres when it is unset.
#
# PG_IMAGE and NATS_IMAGE are the same pins compose deploys and `test.db` runs
# against, declared once at the top of this file. They used to differ - bench ran
# postgres:16-alpine and nats:2.11-alpine against a stack on postgres:17.6 and
# nats:2.14.6 - which meant the numbers described a database a major version
# behind the one the numbers are quoted about, and a planner change between the
# two would have shown up as a konfig regression or hidden a real one.
bench: ## fan-out benchmark against postgres (what people deploy)
	@command -v docker >/dev/null || { echo 'bench needs docker: it starts a throwaway postgres and nats'; exit 1; }
	@docker rm -f konfig-bench-pg konfig-bench-nats >/dev/null 2>&1 || true
	@bash -ec ' \
	own_pg=""; \
	url="$(BENCH_DATABASE_URL)"; \
	if [ -z "$$url" ]; then \
	  docker run -d --rm --name konfig-bench-pg -e POSTGRES_PASSWORD=konfig -e POSTGRES_DB=konfig -e POSTGRES_USER=konfig -p 45432:5432 $(PG_IMAGE) >/dev/null; \
	  own_pg=konfig-bench-pg; \
	  url="postgres://konfig:konfig@localhost:45432/konfig?sslmode=disable"; \
	fi; \
	docker run -d --rm --name konfig-bench-nats -p 42422:4222 $(NATS_IMAGE) -js >/dev/null; \
	cleanup() { kill %1 2>/dev/null; docker rm -f konfig-bench-nats >/dev/null 2>&1; [ -n "$$own_pg" ] && docker rm -f "$$own_pg" >/dev/null 2>&1; return 0; }; \
	trap cleanup EXIT; \
	trap "cleanup; exit 130" INT; \
	trap "cleanup; exit 143" TERM; \
	if [ -n "$$own_pg" ]; then \
	  ready=""; \
	  for i in $$(seq 1 60); do docker exec "$$own_pg" pg_isready -q -U konfig 2>/dev/null && { ready=yes; break; }; sleep 0.5; done; \
	  test -n "$$ready" || { echo "the benchmark postgres never became ready"; docker logs --tail 40 "$$own_pg"; exit 1; }; \
	fi; \
	bench_bin=$$(mktemp -d)/controlplane; \
	go build -o "$$bench_bin" ./cmd/controlplane; \
	log=$$(mktemp); \
	NATS_URL=nats://localhost:42422 PORT=17021 DATABASE_URL="$$url" \
	  JWT_SIGNING_TOKEN=benchmark-signing-token-not-a-secret \
	  BASIC_AUTH_USER=bench BASIC_AUTH_PASSWORD=bench \
	  "$$bench_bin" >"$$log" 2>&1 & \
	up=""; \
	for i in $$(seq 1 60); do curl -sf -o /dev/null http://localhost:17021/health && { up=yes; break; }; sleep 0.5; done; \
	test -n "$$up" || { echo "the benchmark controlplane never became healthy on :17021"; tail -40 "$$log"; exit 1; }; \
	login=$$(curl -sf -u bench:bench -X POST http://localhost:17021/authentication/login) \
	  || { echo "logging in to the benchmark controlplane failed"; tail -40 "$$log"; exit 1; }; \
	token=$$(printf %s "$$login" | tr -d "\n\t " | sed -nE "s/.*\"token\":\"([^\"]+)\".*/\1/p"); \
	test -n "$$token" || { echo "the login response carried no token: $$login"; exit 1; }; \
	go run ./cmd/benchmark -nats nats://localhost:42422 -controlplane http://localhost:17021 -token "$$token" $(BENCH_FLAGS)'

# Generates KONFIG_MASTER_KEY into .env when it is not already set. The leading
# newline is not cosmetic: appending to a file whose last line is unterminated
# concatenates onto that line instead, which produced a .env with no
# KONFIG_MASTER_KEY in it at all while this target reported generating one -
# secrets silently off on a stack that was told to enable them. An extra blank
# line in a dotenv file costs nothing; that failure cost a green e2e.
#
# The key itself wraps every organisation's sealing private key, so a committed
# default would mean every deployment of the README's on-ramp shares one
# publicly known key, and anyone with the repo could open anyone's secrets.
# Generated per deployment, once, and never printed.
env: ## write the generated secrets into .env
	@test -f .env || cp .env.example .env
	@chmod 600 .env
	@grep -qE '^KONFIG_MASTER_KEY=.+' .env || { \
		printf '\nKONFIG_MASTER_KEY=%s\n' "$$(head -c 32 /dev/urandom | base64)" >> .env; \
		echo 'generated KONFIG_MASTER_KEY into .env: it wraps this deployment'"'"'s sealed secrets, so keep it, back it up, and do not commit it'; }
	@grep -qE '^NATS_CONTROLPLANE_PASSWORD=.+' .env || \
		printf '\nNATS_CONTROLPLANE_PASSWORD=%s\n' "$$(head -c 24 /dev/urandom | base64 | tr -d '=+/')" >> .env
	@grep -qE '^NATS_AGENT_PASSWORD=.+' .env || \
		printf '\nNATS_AGENT_PASSWORD=%s\n' "$$(head -c 24 /dev/urandom | base64 | tr -d '=+/')" >> .env
	@grep -qE '^NATS_AGENT_PASSWORD=.+' .env && grep -qE '^NATS_CONTROLPLANE_PASSWORD=.+' .env && \
		echo 'message bus credentials present: the controlplane and the agents authenticate as different users, so an agent cannot publish to another agent or read the event stream (packaging/nats/nats.conf)'
	@grep -qE '^NATS_TOKEN=' .env && \
		echo 'note: NATS_TOKEN is no longer used; the two NATS_*_PASSWORD values replace it and it can be removed from .env' || true
