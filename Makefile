.PHONY: build run-controlplane run-agent benchmark masterkey up up-github down

# Stamped into `konfig version` so a bug report can say which binary it came
# from. Overridable (VERSION=v1.0.0 make build) for a release build; a checkout
# without tags or git still builds, it just reports less. `go install` and
# `go run` set none of this and fall back to the embedded build info instead.
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT ?= $(shell git rev-parse --short HEAD 2>/dev/null)
DATE ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
KONFIG_LDFLAGS = -X main.buildVersion=$(VERSION) -X main.buildCommit=$(COMMIT) -X main.buildDate=$(DATE)

build:
	go build -ldflags "$(KONFIG_LDFLAGS)" -o bin/controlplane ./cmd/controlplane
	go build -ldflags "$(KONFIG_LDFLAGS)" -o bin/agent ./cmd/agent
	go build -ldflags "$(KONFIG_LDFLAGS)" -o bin/konfig ./cmd/konfig

# Fan-out benchmark (roadmap "quick" pillar): an ephemeral NATS + memory-mode
# controlplane on non-default ports (so a running compose stack is untouched),
# then cmd/benchmark drives simulated agents against it. Pass thresholds via
# BENCH_FLAGS="-max-first 2s -max-complete 10s" to make it fail on regression.
benchmark:
	@bash -ec ' \
	docker run -d --rm --name konfig-bench-nats -p 42422:4222 nats:2.11-alpine >/dev/null; \
	go build -o bin/controlplane ./cmd/controlplane; \
	NATS_URL=nats://localhost:42422 PORT=17020 ./bin/controlplane >/dev/null 2>&1 & \
	trap "kill %1 2>/dev/null; docker stop konfig-bench-nats >/dev/null" EXIT; \
	for i in $$(seq 1 50); do curl -sf -o /dev/null http://localhost:17020/health && break; sleep 0.2; done; \
	go run ./cmd/benchmark -nats nats://localhost:42422 -controlplane http://localhost:17020 $(BENCH_FLAGS)'

run-controlplane:
	go run ./cmd/controlplane

run-agent:
	go run ./cmd/agent

# masterkey generates KONFIG_MASTER_KEY into .env when it is not already set. It
# wraps every organisation's sealing private key, so a committed default means
# every deployment of the README's on-ramp shares one publicly known key, and
# anyone with the repo can open anyone's secrets. Generated per deployment, once,
# and never printed.
.PHONY: masterkey
masterkey:
	@test -f .env || cp .env.example .env
	@grep -qE '^KONFIG_MASTER_KEY=.+' .env || { \
		printf 'KONFIG_MASTER_KEY=%s\n' "$$(head -c 32 /dev/urandom | base64)" >> .env; \
		echo 'generated KONFIG_MASTER_KEY into .env: it wraps this deployment'"'"'s sealed secrets, so keep it, back it up, and do not commit it'; }

# The batteries-included stack: seeds an example organisation with a
# username/password owner (admin / admin) and enrols the agents into it.
up: masterkey
	docker compose --profile example up --build

# The same stack, signed into with github and nothing else. No example
# organisation is seeded and username/password login is off, so the organisation
# your first github sign-in creates is the only one: it claims
# AGENT_ENROLMENT_TOKEN, and the agents (carrying the same value) enrol into it
# on their next heartbeat. Needs a github OAuth app (GITHUB_CLIENT_ID /
# GITHUB_CLIENT_SECRET) and AGENT_ENROLMENT_TOKEN, both in .env.
up-github: masterkey
	@grep -qE '^AGENT_ENROLMENT_TOKEN=.+' .env || { \
		echo 'set AGENT_ENROLMENT_TOKEN=<a value of your own> in .env first:'; \
		echo '  the organisation your first github sign-in creates claims it, and the agents enrol into that organisation.'; \
		exit 1; }
	@grep -qE '^GITHUB_CLIENT_ID=.+' .env || { echo 'set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in .env first'; exit 1; }
	BASIC_AUTH_USER= BASIC_AUTH_PASSWORD= docker compose up --build

# Stops both variants; add `-v` yourself to drop the database volume.
down:
	docker compose --profile example down
