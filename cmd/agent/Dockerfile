FROM golang:1.24-alpine AS builder

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

RUN CGO_ENABLED=0 GOOS=linux go build -o controlplane cmd/controlplane/main.go

FROM alpine:latest

WORKDIR /workspace/agent/

COPY --from=builder /app/agent .

EXPOSE 6210

CMD ["./agent"]