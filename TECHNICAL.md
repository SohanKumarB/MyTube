# MyTube

Full-stack video-sharing, distraction-free study, creator analytics, content moderation, and AI video intelligence platform built with React 19, TypeScript, Vite, Node.js, Express, tRPC 11, SQLite, and Drizzle ORM.

## Features

### Core Video Platform (Phases 2–3)
- **Authentication & Sessions**: Local email/password authentication (`scrypt`) with HMAC-signed (`jose`) `HttpOnly` session cookies, profile editing, and password updates (`/auth`, `/settings`).
- **Creator Channels & Studio**: Channel handles (`/channel/:handle`), channel banner/avatar uploads, Creator Studio video management (`/studio`), and per-video analytics (`/studio/videos/:id`).
- **Video Upload & Streaming**: Direct chunked/multipart upload (`/upload`), thumbnail upload, visibility controls (`public`, `unlisted`, `private`), HTTP byte-range streaming (`Range`), and category feeds (`/`, `/explore`).
- **Engagement & Library**: Likes, threaded comments, subscriptions feed (`/subscriptions`), Watch Later (`/watch-later`), Watch History with resume-position tracking (`/history`), and Playlists (`/playlists`, `/playlists/:id`) with playlist autoplay on `/watch/:id`.
- **Search**: Global keyword search across public videos (`/search?q=...`) and full-text transcript segments (`/search?q=...&scope=transcripts`) backed by SQLite FTS5.

### Trust, Safety & Moderation (Phase 4)
- **Content Reporting (Stage C3)**: Authenticated and public video report submission from watch pages and video cards without altering live visibility automatically.
- **Moderator Dashboard (Stage C4)**: Role-gated `/admin` moderation queue supporting report claiming, resolving, dismissing, explicit video blocking/unblocking, pagination, and persistent moderation audit logs.

### AI Video Intelligence (Phase 5 Stages 1, 2A–2C, 5.1–5.2)
- **Transcript & WebVTT Captions**: Creator-managed WebVTT (`.vtt`), SubRip (`.srt`), and plain-text transcripts in Creator Studio with timestamp normalization, transcript versioning, and `<track kind="captions">` playback on `/watch/:id`.
- **Consent-Gated AI Processing**: Explicit per-video external AI consent (`externalAiConsent`) required before sending transcript text to configured AI providers; revoking consent or replacing a transcript invalidates/cancels active jobs.
- **Persistent SQLite AI Job Queue**: Background job worker (`server/aiJobWorker.ts`) generating schema-validated **Summaries**, **Timestamped Chapters**, and **Learning Notes** with hierarchical map-reduce chunking.
- **Ask AI About This Video**: Ephemeral multi-turn transcript-grounded Q&A panel on `/watch/:id` (up to 4 prior turns in-session, never persisted), server-verified quote citations, duration-bounded timestamp links, `evidenceState` classification (`supported`, `conflicting`, `insufficient`), response caching, transcript-version conflict resets, and creator/consent `askAiEnabled` gating.

### Preserved Study Mode
- **Distraction-Free Study Mode (`/study`)**: Original YouTube-playlist study workspace preserved without behavioral changes, persisting study state under `localStorage` key `focustube.library.v1`.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 7, Tailwind CSS 4, Radix UI / shadcn/ui, Wouter |
| Backend | Node.js, Express 4, tRPC 11, SuperJSON, Zod 4 |
| Database | SQLite (`better-sqlite3` with WAL & FTS5) + Drizzle ORM (`drizzle-kit`) |
| AI Providers | OpenAI (`OPENAI_API_KEY`), Gemini (`GEMINI_API_KEY`), legacy Manus config |
| Testing | Vitest 2 |

## Requirements & Setup (Windows 11 / Linux / macOS)

- **Node.js**: `20.19+` or `22.12+` (Docker image uses `node:22-bookworm-slim`)
- **pnpm**: `10.18.0` (declared in `package.json` `packageManager`)

Install dependencies:

```powershell
corepack enable
pnpm install
```

Configure environment variables by creating `.env` from `.env.example`:

| Variable | Purpose | Notes |
| --- | --- | --- |
| `PORT` | HTTP server port | Defaults to `3000` |
| `TRUST_PROXY` | Express proxy hops | Set to `1` behind a single reverse proxy (Nginx/Caddy/Fly/Render) |
| `DATABASE_URL` | SQLite database file path | Defaults to `./data/mytube.db` |
| `MEDIA_STORAGE_DIR` | Uploaded video/image storage directory | Defaults to `./storage/media` |
| `MAX_VIDEO_UPLOAD_MB` | Maximum uploaded video size in MB | Defaults to `500` |
| `MAX_IMAGE_UPLOAD_MB` | Maximum thumbnail/avatar size in MB | Defaults to `5` |
| `JWT_SECRET` | Secret for signing session cookies | **Required** in production (`NODE_ENV=production`) |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | Optional OpenAI provider credentials | Default model: `gpt-4o-mini` |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | Optional Gemini provider credentials | Default model: `gemini-2.5-flash` |
| `BUILT_IN_FORGE_API_URL` / `BUILT_IN_FORGE_API_KEY` | Optional legacy Manus AI provider credentials | Alias fallback for Manus integration |

Run Drizzle migrations and start the development server:

```powershell
pnpm db:migrate
pnpm dev
```

Open `http://localhost:3000`.

## Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Run Express + Vite development server with watch mode |
| `pnpm check` | Type-check frontend and backend (`tsc --noEmit`) |
| `pnpm test` | Run the full Vitest suite (`vitest run`) |
| `pnpm build` | Build frontend (`vite build`) and bundle backend (`esbuild`) into `dist/` |
| `pnpm start` | Start the compiled production server (`node dist/index.js`) |
| `pnpm db:generate` | Generate a Drizzle migration from schema changes |
| `pnpm db:migrate` | Apply pending SQLite migrations (`drizzle/0000`–`0010`) |

On Windows PowerShell where execution policy blocks `pnpm.ps1`, invoke `pnpm.cmd`, `npm.cmd run check`, `npm.cmd test`, and `npm.cmd run build`.

## Database & Migrations

SQLite schema lives in `drizzle/schema.ts` with SQL migrations in `drizzle/`:
- `0000`–`0005`: Users, sessions, channels, videos, categories, likes, comments, subscriptions, playlists, watch later, watch history, creator analytics.
- `0006`–`0007`: Video reporting (`video_reports`), moderation audit log, and moderation status/blocking extensions.
- `0008`: Transcript tables (`video_transcripts`, `video_transcript_segments`) and external AI consent records.
- `0009`–`0010`: AI artifacts (`video_ai_artifacts`), persistent AI job queue (`video_ai_jobs`), and SQLite FTS5 segment/transcript search indexes (`0010_segment_fts.sql`).

## Project Structure

```text
client/src/
  components/         UI, layout, studio, admin moderation, and WatchPage AI components
  lib/                Client state controllers (playback, history sync, study library, AI parsers, search)
  pages/              App routes (Home, Explore, Watch, Search, Studio, Admin, History, Playlists, Study, Auth, Settings)
server/
  _core/              Express entry, session cookies, rate limiting, and AI provider clients
  routers/            tRPC routers (auth, admin, channel, video, engagement, comment, subscription, playlist, watchLater, history, analytics, report, transcript, ai, categories)
  *.ts                SQLite DB helpers, persistent AI job worker, Ask AI service, and Vitest integration tests
drizzle/              Drizzle SQLite schema, migrations 0000–0010, and snapshots
```

## Production & Deployment Checklist

1. Provide a strong random `JWT_SECRET` (minimum 32 characters recommended) and `NODE_ENV=production`.
2. Persist both `DATABASE_URL` (directory containing SQLite DB + `-wal`/`-shm` files) and `MEDIA_STORAGE_DIR` on durable volume storage.
3. Run behind HTTPS termination and set `TRUST_PROXY=1` when behind one reverse proxy so client IP rate limiting and secure cookies behave accurately.
4. Configure `OPENAI_API_KEY` or `GEMINI_API_KEY` if creators will run AI Summaries, Chapters, Learning Notes, or Ask AI.
5. Build with `pnpm build` (or `docker build`) and run `pnpm start` (`CMD ["node", "dist/index.js"]`). Note that server startup runs Drizzle migrations cleanly at boot.

## Known Limitations

- **No Automatic Speech-to-Text / FFmpeg**: Transcripts require creator-supplied `.vtt`, `.srt`, or pasted text; uploaded videos are not automatically transcribed locally.
- **External AI Key Dependency**: Without `OPENAI_API_KEY`, `GEMINI_API_KEY`, or legacy Manus credentials configured in `.env`, AI artifact generation and live Ask AI requests remain unavailable while transcript upload, WebVTT captions, and SQLite FTS5 transcript search continue operating normally.
- **Study Mode Persistence**: `/study` stores playlist libraries in browser `localStorage` (`focustube.library.v1`) rather than server-side user accounts.
