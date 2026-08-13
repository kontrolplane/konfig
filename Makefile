.PHONY: build run-controlplane run-agent benchmark up up-github down

build:
	go build -o bin/controlplane ./cmd/controlplane
	go build -o bin/agent ./cmd/agent
	go build -o bin/konfig ./cmd/konfig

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

# The batteries-included stack: seeds an example organisation with a
# username/password owner (admin / admin) and enrols the agents into it.
up:
	@test -f .env || cp .env.example .env
	docker compose --profile example up --build

# The same stack, signed into with github and nothing else. No example
# organisation is seeded and username/password login is off, so the organisation
# your first github sign-in creates is the only one: it claims
# AGENT_ENROLMENT_TOKEN, and the agents (carrying the same value) enrol into it
# on their next heartbeat. Needs a github OAuth app (GITHUB_CLIENT_ID /
# GITHUB_CLIENT_SECRET) and AGENT_ENROLMENT_TOKEN, both in .env.
up-github:
	@test -f .env || cp .env.example .env
	@grep -qE '^AGENT_ENROLMENT_TOKEN=.+' .env || { \
		echo 'set AGENT_ENROLMENT_TOKEN=<a value of your own> in .env first:'; \
		echo '  the organisation your first github sign-in creates claims it, and the agents enrol into that organisation.'; \
		exit 1; }
	@grep -qE '^GITHUB_CLIENT_ID=.+' .env || { echo 'set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in .env first'; exit 1; }
	BASIC_AUTH_USER= BASIC_AUTH_PASSWORD= docker compose up --build

# Stops both variants; add `-v` yourself to drop the database volume.
down:
	docker compose --profile example down
