.PHONY: build run-controlplane run-agent

build:
    go build -o bin/controlplane cmd/controlplane/main.go
    go build -o bin/agent cmd/agent/main.go

run-controlplane:
    go run cmd/controlplane/main.go

run-agent:
    go run cmd/agent/main.go

docker-up:
    docker-compose up --build

docker-down:
    docker-compose down
