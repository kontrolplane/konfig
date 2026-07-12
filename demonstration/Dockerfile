# Demonstration agent: the konfig agent plus a SysV-managed "traefik" service
# the self-heal loop can start, watch, and restart. Build context is the repo root.
FROM golang:1.25-alpine AS builder

WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o agent ./cmd/agent

FROM debian:bookworm-slim

# procps provides pgrep/pkill for the init script; the base image already ships
# the SysV `service` command the agent's service resource drives.
RUN apt-get update \
  && apt-get install -y --no-install-recommends procps \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace/agent/
COPY --from=builder /app/agent .
COPY demonstration/traefik-daemon /usr/local/bin/traefik-daemon
COPY demonstration/traefik.init /etc/init.d/traefik
RUN chmod +x /usr/local/bin/traefik-daemon /etc/init.d/traefik

CMD ["./agent"]
