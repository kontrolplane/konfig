# The builder stays on the native architecture and cross-compiles to $TARGETARCH
# rather than running under QEMU: the release job builds linux/amd64 and
# linux/arm64 from one amd64 runner, and emulating a Go build is minutes per
# platform for a binary that cross-compiles for free (CGO is off).
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS builder

# Stamped from the release workflow, so an image can say which build it is.
ARG VERSION=dev
ARG COMMIT=unknown
ARG DATE=unknown
ARG TARGETARCH

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

# The stamps live in internal/version, not in package main: cmd/agent/main.go is
# four lines that call agent.Run, and declares no variables at all. A -X against
# a symbol the binary does not have is silently ignored by the linker, so the old
# `-X main.buildVersion=...` landed nowhere and every container-built agent
# reported whatever the embedded build info happened to say - a
# v0.0.0-<date>-<sha> pseudo-version - instead of the tag it was released under.
# These are the same three variables the Makefile stamps (see LDFLAGS there),
# buildDate included, which this file never passed at all.
#
# -s -w strips the symbol table and DWARF, cutting the static binary from ~9.7M
# to ~6.5M with no runtime cost; the agent is small on purpose.
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build \
      -ldflags="-s -w \
        -X github.com/kontrolplane/konfig/internal/version.buildVersion=${VERSION} \
        -X github.com/kontrolplane/konfig/internal/version.buildCommit=${COMMIT} \
        -X github.com/kontrolplane/konfig/internal/version.buildDate=${DATE}" \
      -o agent ./cmd/agent

# debian-slim ships the SysV `service` command, so service resources work;
# alpine has no init/service manager. ca-certificates lets the archive resource
# (and any HTTPS fetch) verify TLS; git backs the git resource (internal/agent/git.go).
# Pinned: see the controlplane image for why a released tag cannot sit on a
# moving base. Bump the date when a bookworm point release lands.
FROM debian:bookworm-20260824-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace/agent/

COPY --from=builder /app/agent .

# Runs as root, deliberately and unlike the controlplane image. The agent's job
# is to install packages, write under /etc and restart units, and its identity
# lives in /etc/konfig (internal/agent/identity.go); a USER line here would make
# every converge fail on the first package resource. The controlplane, which
# only reads a repository and talks to postgres and nats, does drop to 65532.
CMD ["./agent"]
