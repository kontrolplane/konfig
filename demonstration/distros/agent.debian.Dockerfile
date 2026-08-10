# Debian agent running under systemd, exactly as a real host runs it (the agent
# is a systemd service, and service/sysctl resources drive the live init). Build
# context is the repo root. Needs a systemd-capable runtime: the compose service
# runs it privileged with a tmpfs on /run (see compose.yaml).
FROM golang:1.25-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o konfig-agent ./cmd/agent

FROM debian:bookworm-slim
ENV container=docker
# systemd (systemd-sysv provides /sbin/init) and dbus so timedatectl works;
# ca-certificates/git/procps for the agent; and the packages konfig-state's
# baseline manages, preinstalled so the demo converges deterministically without
# depending on the container having package-mirror egress (openssh-server is
# assumed present on a real host). Tier packages (postgresql, redis) still
# install at converge, so the demo shows real package management on those tiers;
# the apt lists are kept for that.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
     systemd systemd-sysv dbus \
     ca-certificates git procps \
     openssh-server chrony nftables fail2ban unattended-upgrades cron curl vim htop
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
