FROM golang:1.25-alpine AS builder

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

RUN CGO_ENABLED=0 GOOS=linux go build -o controlplane ./cmd/controlplane

FROM alpine:latest

# git is used to sync org git sources into the file store.
RUN apk add --no-cache git

WORKDIR /workspace/controlplane/

COPY --from=builder /app/controlplane .

EXPOSE 10720

CMD ["./controlplane"]