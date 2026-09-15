# Alpine agent: apk + OpenRC (rc-service). Build context is the repo root.
#
# The agent is PID 1 here, unlike the debian image, which boots systemd and runs
# the agent as a unit. That is deliberate: OpenRC's own init needs a real boot to
# reach a runlevel, and an alpine host that has to be privileged to start is a
# worse demonstration than one that starts anywhere. `rc-service` works against
# the runtime the CMD lays down, so `service` resources converge; what this image
# cannot show is the agent surviving its own restart the way the systemd unit
# does. See demonstration/distros/README.md.
FROM golang:1.26-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
# -s -w strips the symbol table and DWARF. Measured on this tree: 10,740,045 ->
# 7,471,266 bytes, a 30% cut with no runtime cost. cmd/agent/Dockerfile has
# carried these flags from the start; the demonstration and per-distro images
# did not, so every agent anyone actually ran was the unstripped build.
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o konfig-agent ./cmd/agent

# 3.20 went end-of-life on 2026-04-01. Pinned to the same release the
# controlplane image uses, so there is one alpine to bump, not two.
FROM alpine:3.22
RUN apk add --no-cache ca-certificates git openrc
COPY --from=builder /app/konfig-agent /usr/local/bin/konfig-agent
# Initialise the OpenRC runtime so `rc-service` works without a full boot.
CMD ["sh", "-c", "mkdir -p /run/openrc && touch /run/openrc/softlevel && exec konfig-agent"]
