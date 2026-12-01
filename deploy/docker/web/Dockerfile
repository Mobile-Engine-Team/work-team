# Web Host: DSH + built product-bundle, proxies to the api service.
FROM node:24-bookworm AS build
WORKDIR /src
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages ./packages
COPY desktop ./desktop
COPY scripts ./scripts
COPY deploy/package.json deploy/package-lock.json ./deploy/
RUN corepack enable \
  && corepack prepare pnpm@11.28.5 --activate \
  && pnpm install --frozen-lockfile \
  && pnpm build \
  && cd deploy && npm ci --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --home /var/lib/workbench --create-home workbench
WORKDIR /var/lib/workbench
COPY --from=build /src/packages /opt/workbench/packages
COPY --from=build /src/desktop/renderer/vendor /opt/workbench/desktop/renderer/vendor
COPY --from=build /src/deploy/node_modules /opt/workbench/tools/node_modules
COPY --from=build /src/node_modules /opt/workbench/node_modules
COPY deploy/docker/web/entrypoint.py /usr/local/bin/entrypoint.py
RUN chmod +x /usr/local/bin/entrypoint.py \
  && chown -R workbench:workbench /var/lib/workbench /opt/workbench
USER workbench
ENV WORKBENCH_HOST=0.0.0.0 \
    WORKBENCH_WEB_PORT=19016 \
    WORKBENCH_API=http://api:8080 \
    PATH=/opt/workbench/tools/node_modules/.bin:/usr/local/bin:/usr/bin:/bin
EXPOSE 19016
ENTRYPOINT ["python3", "/usr/local/bin/entrypoint.py"]