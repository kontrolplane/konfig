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
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o agent ./cmd/agent

FROM fedora:40
RUN dnf install -y ca-certificates git && dnf clean all
COPY --from=builder /app/agent /usr/local/bin/agent
CMD ["agent"]
