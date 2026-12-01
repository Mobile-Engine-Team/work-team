# Builds API + migrate with the same assemble.sh path as local prepare.
FROM golang:1.25-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates python3 git \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY backend /src/backend
RUN mkdir -p /src/.local/downloads /out/bin \
  && /src/backend/assemble.sh /tmp/multica /src/.local/downloads \
  && cd /tmp/multica/server \
  && GOTOOLCHAIN=go1.26.9 go build -trimpath -o /out/bin/api ./cmd/server \
  && GOTOOLCHAIN=go1.26.9 go build -trimpath -o /out/bin/migrate ./cmd/migrate \
  && GOTOOLCHAIN=go1.26.9 go build -trimpath -o /out/bin/workteam ./cmd/multica \
  && cp -R /tmp/multica/server/migrations /out/migrations \
  && cp -R /tmp/multica/server/workbench-pi /out/workbench-pi

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --home /var/lib/workbench --create-home workbench
WORKDIR /var/lib/workbench
COPY --from=build /out/bin/api /out/bin/migrate /out/bin/workteam /usr/local/bin/
COPY --from=build /out/migrations /var/lib/workbench/migrations
COPY --from=build /out/workbench-pi /var/lib/workbench/workbench-pi
COPY deploy/docker/api/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/api /usr/local/bin/migrate /usr/local/bin/workteam \
  && ln -sfn workteam /usr/local/bin/multica \
  && mkdir -p /var/lib/workbench/uploads /var/lib/workbench/work-sessions \
  && chown -R workbench:workbench /var/lib/workbench
USER workbench
ENV PORT=8080 \
    LISTEN_ADDR=0.0.0.0 \
    APP_ENV=production \
    WORKBENCH_PASSWORD_AUTH=1 \
    ATTACHMENT_DOWNLOAD_MODE=proxy \
    LOCAL_UPLOAD_DIR=/var/lib/workbench/uploads \
    WORKBENCH_WORK_SESSIONS=/var/lib/workbench/work-sessions \
    MULTICA_WORKBENCH_PI_SCRIPT=/var/lib/workbench/workbench-pi/main.mjs \
    MULTICA_WORKBENCH_PRO_ENABLED=0
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
