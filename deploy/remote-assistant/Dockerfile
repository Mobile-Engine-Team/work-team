FROM golang:1.26.9-bookworm AS build
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends python3 git ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY backend /src/backend
RUN backend/assemble.sh /tmp/assembled /tmp/downloads
WORKDIR /tmp/assembled/server
RUN CGO_ENABLED=0 go build -trimpath -o /remote-assistant ./cmd/remote-assistant

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* && mkdir /node && chown 65532:65532 /node
USER 65532:65532
COPY --from=build /remote-assistant /usr/local/bin/remote-assistant
WORKDIR /node
ENTRYPOINT ["/usr/local/bin/remote-assistant"]
