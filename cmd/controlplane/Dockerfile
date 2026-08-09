FROM golang:1.25-alpine AS builder

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

RUN CGO_ENABLED=0 GOOS=linux go build -o controlplane ./cmd/controlplane

FROM alpine:latest

# git is used to sync org git sources into the file store. Mark all repositories
# safe so cloning a mounted git source owned by another user is not rejected.
RUN apk add --no-cache git \
  && git config --system --add safe.directory '*'

WORKDIR /workspace/controlplane/

COPY --from=builder /app/controlplane .

EXPOSE 10720

CMD ["./controlplane"]