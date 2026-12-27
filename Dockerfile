# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder
WORKDIR /app

# Native build toolchain for better-sqlite3 if prebuilt binaries are unavailable
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
# Skip unused dev-only workerd binary install during Railway Node build
RUN CI=1 pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm rebuild better-sqlite3 esbuild @tailwindcss/oxide

COPY client ./client
COPY server ./server
COPY shared ./shared
COPY drizzle ./drizzle
COPY vite.config.ts tsconfig.json ./

RUN pnpm build:railway

FROM node:22-bookworm-slim AS runner
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
# Install production dependencies only (excludes wrangler, miniflare, and workerd)
RUN CI=1 pnpm install --prod --frozen-lockfile && apt-get purge -y python3 make g++ && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/drizzle ./drizzle

# Railway persistent volume configuration (single-replica only):
# Attach one persistent volume at /data and set:
#   DATABASE_URL=/data/db/mytube.db
#   MEDIA_STORAGE_DIR=/data/media
ENV NODE_ENV=production
ENV PORT=3000
ENV TRUST_PROXY=1

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
