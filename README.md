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

## License

MIT
