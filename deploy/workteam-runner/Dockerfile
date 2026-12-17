# All-in-One WorkTeam Runner Image
# Bundles: workteam-runner (unified daemon) + workteam CLI + all built-in system skills.
# Mount Mobile Coder (`mc`) into /usr/local/bin/mc or bake it in to enable full Mobile Coder execution.

FROM golang:1.26.9-bookworm AS build
WORKDIR /src
# Acquire::Retries: host proxy/fake-IP (e.g. Clash 198.18.0.0/15) often truncates apt bodies.
RUN apt-get update \
 && apt-get install -y --no-install-recommends -o Acquire::Retries=5 \
      python3 git ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
COPY backend /src/backend
RUN backend/assemble.sh /tmp/assembled /tmp/downloads
WORKDIR /tmp/assembled/server
RUN CGO_ENABLED=0 go build -trimpath -o /out/workteam-runner ./cmd/workteam-runner \
 && CGO_ENABLED=0 go build -trimpath -o /out/workteam ./cmd/multica

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends -o Acquire::Retries=5 \
      ca-certificates git curl \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data/runner && chown 65532:65532 /data/runner
USER 65532:65532
COPY --from=build /out/workteam-runner /usr/local/bin/workteam-runner
COPY --from=build /out/workteam /usr/local/bin/workteam
ENV WORK_DIR=/data/runner \
    WORKBENCH_WORKTEAM_PATH=/usr/local/bin/workteam
WORKDIR /data/runner
ENTRYPOINT ["/usr/local/bin/workteam-runner"]
