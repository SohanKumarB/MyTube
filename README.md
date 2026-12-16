# MyTube

MyTube is a modern full-stack video-sharing platform built with React, TypeScript, Vite, Express, tRPC, and SQLite (via Drizzle ORM), featuring an integrated distraction-free **Study Mode** for YouTube playlists.

## Features (Phase 2)

- **Modern Responsive App Shell**: Collapsible sidebar, mobile drawer, sticky search bar with suggestions, theme toggle (Light/Dark), notifications popover, and profile menu.
- **Full Route Architecture**: Home (`/`), Watch (`/watch/:id`), Explore & Trending (`/explore`), Search (`/search`), Channel (`/channel/:handle`), Upload (`/upload`), Playlists & Watch Later (`/playlists`), History (`/history`), Subscriptions (`/subscriptions`), Study Mode (`/study`), Creator Studio (`/studio`), Admin (`/admin`), Settings (`/settings`), and Auth (`/auth`).
- **Preserved Study Mode (`/study`)**: Distraction-free YouTube playlist player with URL parsing, custom playback controls, lesson scanning, completion tracking, progress percentage, resume last lesson, and `localStorage` persistence under `focustube.library.v1`.
- **SQLite + Drizzle ORM Foundation**: Zero-setup local SQLite storage (`./data/mytube.db` via `better-sqlite3`) with automatic migration execution and default category seeding on startup.
- **Environment-Based AI Foundation**: Provider abstraction supporting `OPENAI_API_KEY`, `GEMINI_API_KEY`, and optional `MANUS_API_KEY`, with graceful unconfigured fallbacks and zero keys exposed to the client.

## Requirements

- **Node.js** 20.19+ or 22.12+ (tested on Node 24)
- **pnpm** 10.18.0 (via Corepack or standalone install)

## Local Setup

1. Clone and install dependencies:
   ```bash
   git clone https://github.com/SohanKumarB/MyTube.git
   cd MyTube
   corepack pnpm install --frozen-lockfile
   ```
2. Optional environment configuration:
   ```bash
   cp .env.example .env
   ```
   By default, MyTube stores its SQLite database at `./data/mytube.db` and runs without requiring any external database server or AI API key.
3. Run the development server:
   ```bash
   corepack pnpm dev
   ```
   Open `http://localhost:3000`.

## Useful Commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Run Express + Vite development server on port 3000 |
| `pnpm build` | Build frontend (`dist/public/`) and backend (`dist/index.js`) |
| `pnpm start` | Run the production server |
| `pnpm check` | Run TypeScript typechecking (`tsc --noEmit`) |
| `pnpm test` | Run Vitest unit & integration tests |
| `pnpm db:generate` | Generate Drizzle SQLite migrations |
| `pnpm db:migrate` | Apply Drizzle migrations to SQLite |

## Production Configuration & Security Notes

- **Strong `JWT_SECRET` required in production**: When `NODE_ENV=production`, server startup refuses missing, weak, low-entropy, or placeholder secrets such as `.env.example`'s default (`change-me-to-a-long-random-secret`). Generate a random secret of at least 32 characters (e.g. `openssl rand -hex 32`) in `JWT_SECRET` (or `MANUS_JWT_SECRET`).
- **HTTPS required for production session cookies**: Production deployments set session cookies with `HttpOnly`, `Secure`, and `SameSite=None`, so browsers require HTTPS (terminated by TLS or a reverse proxy). Local HTTP development (`localhost` / `127.0.0.1` / `[::1]` with `NODE_ENV !== "production"`) continues to work over `http://localhost:3000`.
- **`TRUST_PROXY` reverse-proxy guidance**: Keep `TRUST_PROXY=false` (default) when directly exposed. When running behind a trusted reverse proxy (such as Nginx, Caddy, or a platform ingress) that sets `X-Forwarded-For` and `X-Forwarded-Proto`, set `TRUST_PROXY=1` or `TRUST_PROXY=loopback`. Unsupported values including `TRUST_PROXY=true` are rejected and safely disabled (`false`) to prevent unrestricted header spoofing.

## License

MIT
