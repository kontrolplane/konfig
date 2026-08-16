# Alpine agent: apk + OpenRC (rc-service). Build context is the repo root.
FROM golang:1.26-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o agent ./cmd/agent

FROM alpine:3.20
RUN apk add --no-cache ca-certificates git openrc
COPY --from=builder /app/agent /usr/local/bin/agent
# Initialise the OpenRC runtime so `rc-service` works without a full boot.
CMD ["sh", "-c", "mkdir -p /run/openrc && touch /run/openrc/softlevel && exec agent"]
