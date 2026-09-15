FROM golang:1.26-alpine AS server

ARG VERSION=dev
ARG COMMIT=unknown
ARG DATE=unknown

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

# The console is served by a static file server of our own rather than by a web
# server image: it is a directory of files with one entry point, and every line
# of configuration a real one would bring is a line that can disagree with the
# controlplane's posture. See internal/console for what it does and does not do.
RUN CGO_ENABLED=0 GOOS=linux go build \
      -ldflags="-s -w \
        -X github.com/kontrolplane/konfig/internal/version.buildVersion=${VERSION} \
        -X github.com/kontrolplane/konfig/internal/version.buildCommit=${COMMIT} \
        -X github.com/kontrolplane/konfig/internal/version.buildDate=${DATE}" \
      -o console ./cmd/console

FROM node:22-alpine AS builder

WORKDIR /app/client

# Dependencies first, so a source-only change does not reinstall them. npm ci
# rather than install: the lockfile is the input, and a build that resolves a
# different tree than CI tested is not the same console.
COPY client/package.json client/package-lock.json ./
RUN npm ci

COPY client/ ./

# VITE_API_URL is deliberately left unset. Vite inlines it at build time, which
# would bind this image to one controlplane URL; the console reads
# window.__KONFIG_CONFIG__ from /config.js first, so the URL is a property of
# the deployment rather than of the build. See client/src/lib/runtime-config.ts.
RUN npm run build

# The same base the controlplane ships on, pinned for the same reason: a base
# that moves under a released tag means the image behind v1.2.3 is not the same
# thing next month.
FROM alpine:3.22

WORKDIR /workspace/console/

COPY --from=server /app/console .
COPY --from=builder /app/client/dist ./public

# Unprivileged, and the same uid as the controlplane so a cluster policy can
# hold both to one rule. Nothing here is written at runtime: the bundle is
# read-only, and the controlplane URL comes from CONSOLE_API_URL rather than
# from a file somebody has to mount in.
RUN addgroup -g 65532 -S konfig && adduser -u 65532 -S -G konfig konfig \
  && chown -R konfig:konfig /workspace/console
USER 65532:65532

EXPOSE 8080

# Shell form, so ${PORT} expands to whatever the binary was told to listen on.
# wget rather than curl: alpine ships busybox wget and no curl, --spider is a
# HEAD, and the mux answers HEAD because a Go 1.22 "GET" pattern matches it.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3   CMD wget -q --spider "http://127.0.0.1:${PORT:-8080}/healthz" || exit 1

CMD ["./console"]
