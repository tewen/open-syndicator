# Production images for Open Syndicator. One file, four targets that share layers:
#
#   docker build --target api     -t open-syndicator-api .
#   docker build --target worker  -t open-syndicator-worker .
#   docker build --target migrate -t open-syndicator-migrate .
#   docker build --target web     -t open-syndicator-web --build-arg API_ORIGIN=http://api:4000 .
#
# The API, worker and migrations run their TypeScript sources through tsx (the workspace packages
# export ./src/*.ts and the code relies on bundler-style extensionless imports, so there is no
# separate compile step). The web app is a Next.js standalone build. See docs/DEPLOYMENT.md.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable pnpm
WORKDIR /app
# Workspace manifests only, so dependency layers are cached until a manifest or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
COPY packages/finance/package.json packages/finance/
COPY packages/nacha/package.json packages/nacha/
# Download pnpm itself now, at build time, not on first use.
RUN pnpm --version

# ---------------------------------------------------------------------------------------------
# Production dependencies of the API and worker (and the workspace packages they use).
FROM base AS server-deps
RUN pnpm install --frozen-lockfile --prod --filter "@os/api..." --filter "@os/worker..."

# ---------------------------------------------------------------------------------------------
# Shared runtime for api, worker and migrate.
FROM ${NODE_IMAGE} AS server
ENV NODE_ENV=production
WORKDIR /app
COPY --from=server-deps /app /app
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker
# Files stay root-owned and read-only to the app; tsx caches compiled files in /tmp.
USER node

FROM server AS api
WORKDIR /app/apps/api
ENV HOST=0.0.0.0 PORT=4000
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--import", "tsx", "src/server.ts"]

FROM server AS worker
WORKDIR /app/apps/worker
CMD ["node", "--import", "tsx", "src/main.ts"]

FROM server AS migrate
WORKDIR /app/packages/db
CMD ["node", "--import", "tsx", "src/migrate-cli.ts"]

# ---------------------------------------------------------------------------------------------
FROM base AS web-build
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
# The web app can embed the API (src/app/api), so its sources must resolve at build time.
COPY packages packages
COPY apps/api apps/api
COPY apps/web apps/web
# The /api rewrite target is compiled into the build, so it is a build argument, not a runtime
# variable. The default matches the api service in docker-compose.prod.yml.
ARG API_ORIGIN=http://api:4000
ENV NODE_ENV=production NEXT_OUTPUT=standalone API_ORIGIN=${API_ORIGIN}
RUN pnpm --filter @os/web build

FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=web-build /app/apps/web/.next/standalone ./
COPY --from=web-build /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=web-build /app/apps/web/public ./apps/web/public
# Next writes its runtime cache under .next/cache; everything else stays root-owned.
RUN mkdir -p apps/web/.next/cache && chown node:node apps/web/.next/cache
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
