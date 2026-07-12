# Fedora agent: dnf. Build context is the repo root.
# ponytail: no systemd here, so `service` resources can't converge (systemd needs
# to run as PID 1, i.e. a privileged container); package/file/facts work fine.
FROM golang:1.25-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o agent ./cmd/agent

FROM fedora:40
RUN dnf install -y ca-certificates git && dnf clean all
COPY --from=builder /app/agent /usr/local/bin/agent
CMD ["agent"]
