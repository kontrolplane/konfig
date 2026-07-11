FROM golang:1.25-alpine AS builder

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

RUN CGO_ENABLED=0 GOOS=linux go build -o agent ./cmd/agent

# debian-slim ships the SysV `service` command, so service resources work;
# alpine has no init/service manager.
FROM debian:bookworm-slim

WORKDIR /workspace/agent/

COPY --from=builder /app/agent .

CMD ["./agent"]