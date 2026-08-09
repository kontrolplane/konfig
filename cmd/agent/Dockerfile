FROM golang:1.25-alpine AS builder

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

# -s -w strips the symbol table and DWARF, cutting the static binary from ~9.7M
# to ~6.5M with no runtime cost; the agent is small on purpose.
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o agent ./cmd/agent

# debian-slim ships the SysV `service` command, so service resources work;
# alpine has no init/service manager. ca-certificates lets the archive resource
# (and any HTTPS fetch) verify TLS; git backs the git resource.
FROM debian:bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace/agent/

COPY --from=builder /app/agent .

CMD ["./agent"]