# Fedora agent: dnf. Build context is the repo root.
# note: no systemd here, so `service` resources can't converge (systemd needs
# to run as PID 1, i.e. a privileged container); package/file/facts work fine.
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

# fedora:40 has been end-of-life since May 2025. The repositories still resolve,
# so the build kept passing, but nothing in this image has had an update -
# security ones included - for over a year, and a harness whose whole purpose is
# to say "this is what konfig does on Fedora" should be a Fedora anyone still
# runs. 44 is current; Fedora ships every six months and supports a release for
# about thirteen, so this wants a bump roughly once a year.
FROM fedora:44
# install_weak_deps=False: dnf pulls recommends by default, which is how a
# two-package install became a 470MB image (380MB with this). It is the dnf
# equivalent of the --no-install-recommends the debian images already use.
RUN dnf install -y --setopt=install_weak_deps=False ca-certificates git \
  && dnf clean all
COPY --from=builder /app/konfig-agent /usr/local/bin/konfig-agent
CMD ["konfig-agent"]
