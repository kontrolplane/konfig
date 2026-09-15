FROM golang:1.26-alpine AS builder

# Stamped from the release workflow, so an image can say which build it is. An
# unstamped controlplane answers /version with empty strings, which is exactly
# the thing a bug report needs and a rollout needs to compare against.
ARG VERSION=dev
ARG COMMIT=unknown
ARG DATE=unknown

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

RUN CGO_ENABLED=0 GOOS=linux go build \
      -ldflags="-s -w \
        -X github.com/kontrolplane/konfig/internal/version.buildVersion=${VERSION} \
        -X github.com/kontrolplane/konfig/internal/version.buildCommit=${COMMIT} \
        -X github.com/kontrolplane/konfig/internal/version.buildDate=${DATE}" \
      -o controlplane ./cmd/controlplane
# The agent binary doubles as the agentless applier the controlplane copies to
# ssh_hosts to converge them; ship it in the image (stripped, matching the
# controlplane's architecture).
RUN CGO_ENABLED=0 GOOS=linux go build \
      -ldflags="-s -w \
        -X github.com/kontrolplane/konfig/internal/version.buildVersion=${VERSION} \
        -X github.com/kontrolplane/konfig/internal/version.buildCommit=${COMMIT} \
        -X github.com/kontrolplane/konfig/internal/version.buildDate=${DATE}" \
      -o konfig-agent ./cmd/agent

# Pinned rather than :latest. A base that moves under a released tag means the
# image behind v1.2.3 is not the same thing next month, which defeats the point
# of tagging it.
FROM alpine:3.22

# git is used to sync org git sources into the file store. Mark all repositories
# safe so cloning a mounted git source owned by another user is not rejected.
# ca-certificates so cloning an https remote can verify the forge.
RUN apk add --no-cache git ca-certificates \
  && git config --system --add safe.directory '*'

WORKDIR /workspace/controlplane/

COPY --from=builder /app/controlplane .
COPY --from=builder /app/konfig-agent /usr/local/lib/konfig/konfig-agent

# Unprivileged. The controlplane binds a high port, reads a repository and talks
# to postgres and nats; none of that needs root, and running as root by default
# hands a container escape the host. Declared as a numeric uid so a cluster
# enforcing runAsNonRoot can verify it without resolving /etc/passwd.
RUN addgroup -g 65532 -S konfig && adduser -u 65532 -S -G konfig konfig \
  && chown -R konfig:konfig /workspace/controlplane
USER 65532:65532

EXPOSE 10720

CMD ["./controlplane"]