# Targets: web, worker, migrate. Build for linux/arm64. No secret is needed to build any of them.
FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS node-base
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY infra/cdk/package.json infra/cdk/

FROM node-base AS web-build
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm install --frozen-lockfile --filter @sak/web
COPY tsconfig.json ./
COPY apps/web apps/web
RUN pnpm --filter @sak/web build

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=web-build /src/apps/web/.next/standalone ./
COPY infra/certs/rds-global-bundle.pem /etc/ssl/rds.pem
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]

FROM rust:1.99.1-slim-bookworm@sha256:f2c004e3d2d8b547e8cf7ffbc29205385f4e71d23e53e4e383065db5e9f822cd AS worker-build
RUN apt-get update && apt-get install -y --no-install-recommends cmake gcc g++ make && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY workers workers
COPY tests/fixtures/demo tests/fixtures/demo
RUN cargo build --release --locked

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS worker
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY infra/certs/rds-global-bundle.pem /etc/ssl/rds.pem
COPY --from=worker-build /src/target/release/processor /usr/local/bin/processor
USER 65532:65532
CMD ["processor"]

FROM node-base AS migrate
RUN pnpm install --frozen-lockfile --filter seo-agent-kit --ignore-scripts
COPY tsconfig.json ./
COPY scripts scripts
COPY db db
COPY infra/certs/rds-global-bundle.pem /etc/ssl/rds.pem
USER node
CMD ["node_modules/.bin/tsx", "scripts/migrate-deployed.ts"]
