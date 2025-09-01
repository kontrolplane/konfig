FROM golang:1.24-alpine AS builder

WORKDIR /app
COPY go.mod ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 go build -o controlplane cmd/controlplane/main.go
RUN CGO_ENABLED=0 go build -o agent cmd/agent/main.go

FROM alpine:latest
RUN apk --no-cache add ca-certificates
WORKDIR /root/

COPY --from=builder /app/controlplane .
COPY --from=builder /app/agent .

CMD ["./controlplane"]
