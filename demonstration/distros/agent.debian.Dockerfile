# Debian agent running under systemd, exactly as a real host runs it (the agent
# is a systemd service, and service/sysctl resources drive the live init). Build
# context is the repo root. Needs a systemd-capable runtime: the compose service
# runs it privileged with a tmpfs on /run (see compose.yaml).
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

FROM debian:bookworm-20260824-slim
ENV container=docker
# Only the boot substrate the agent cannot install for itself: systemd
# (systemd-sysv provides /sbin/init) and dbus so systemctl/timedatectl work, and
# ca-certificates so the agent's first TLS calls succeed before it converges.
# Everything the fleet actually runs (openssh-server, chrony, nftables,
# fail2ban, cron, PostgreSQL, the aws cli, and the rest) is declared in
# konfig-state and installed by konfig at converge, exactly as on a real host.
# procps provides `sysctl`, which the agent execs to apply sysctl resources:
# substrate the agent needs to do its job, like systemctl from systemd.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
     systemd systemd-sysv dbus ca-certificates procps \
  && rm -rf /var/lib/apt/lists/*
# Drop units that cannot work in a container, so boot is quick and quiet.
RUN rm -f /lib/systemd/system/systemd-udevd* \
          /lib/systemd/system/systemd-modules-load.service \
          /lib/systemd/system/systemd-firstboot.service \
  && systemctl mask systemd-udevd.service systemd-modules-load.service \
       systemd-firstboot.service getty.target 2>/dev/null || true

COPY --from=builder /app/konfig-agent /usr/local/bin/konfig-agent
COPY demonstration/distros/konfig-agent.service /etc/systemd/system/konfig-agent.service
RUN systemctl enable konfig-agent.service

# SIGRTMIN+3 is systemd's shutdown signal, so `docker stop` halts it cleanly.
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
