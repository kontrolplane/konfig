.PHONY: build run-controlplane run-agent benchmark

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

up:
	@test -f .env || cp .env.example .env
	docker compose up --build

down:
	docker compose down
