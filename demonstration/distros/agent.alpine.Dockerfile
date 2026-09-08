# Alpine agent: apk + OpenRC (rc-service). Build context is the repo root.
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

FROM alpine:3.20
RUN apk add --no-cache ca-certificates git openrc
COPY --from=builder /app/agent /usr/local/bin/agent
# Initialise the OpenRC runtime so `rc-service` works without a full boot.
CMD ["sh", "-c", "mkdir -p /run/openrc && touch /run/openrc/softlevel && exec agent"]
