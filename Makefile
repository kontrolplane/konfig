.PHONY: build run-controlplane run-agent

build:
	go build -o bin/controlplane ./cmd/controlplane
	go build -o bin/agent ./cmd/agent
	go build -o bin/konfig ./cmd/konfig

run-controlplane:
	go run ./cmd/controlplane

run-agent:
	go run ./cmd/agent

up:
	@test -f .env || cp .env.example .env
	docker compose up --build

down:
	docker compose down
