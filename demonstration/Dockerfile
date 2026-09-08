# Demonstration agent: the konfig agent plus a SysV-managed "traefik" service
# the self-heal loop can start, watch, and restart. Build context is the repo root.
FROM golang:1.26-alpine AS builder

WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
# -s -w strips the symbol table and DWARF. Measured on this tree: 10,740,045 ->
# 7,471,266 bytes, a 30% cut with no runtime cost. cmd/agent/Dockerfile has
# carried these flags from the start; the demonstration and per-distro images
# did not, so every agent anyone actually ran was the unstripped build.
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o agent ./cmd/agent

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
