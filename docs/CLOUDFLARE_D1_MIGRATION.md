# MyTube — Cloudflare D1 Migration & Rollback Runbook

This runbook covers migrating MyTube's SQLite schema and data to Cloudflare D1 without modifying or risking the existing local Node.js SQLite database.

## 1. Migration Directory Layout

- `drizzle/` — Original Drizzle migrations generated for local Node.js (`better-sqlite3`), kept untouched for `pnpm dev` / `pnpm start` / Node tests.
- `drizzle-d1/` — Cloudflare D1-compatible SQL migrations:
  - `0000`–`0006`, `0008`–`0010`: Mirrored from `drizzle/`.
  - `0007_strange_orphan.sql`: Replaces `PRAGMA foreign_keys=OFF/ON` (which D1 rejects inside migration transactions) with `PRAGMA defer_foreign_keys = on;`.
  - `0011_seed_categories.sql`: Idempotent `INSERT OR IGNORE` category seed data replacing runtime seed helpers in Node startup.

## 2. Applying Schema Migrations

Local D1 emulation:

```powershell
corepack pnpm exec wrangler d1 migrations apply DB --local
```

Remote D1 (when authorized and `wrangler.jsonc` has the real `database_id`):

```powershell
corepack pnpm exec wrangler d1 migrations apply DB --remote
```

## 3. Data Export / Import Procedure (Existing SQLite → D1)

1. **Snapshot the source SQLite database first** (never read/write a live DB file directly):
   ```powershell
   sqlite3 data/mytube.db ".backup data/mytube-backup.db"
   ```
2. **Export data-only `INSERT` statements in FK-safe dependency order** (`users`, `user_credentials`, `sessions`, `categories`, `channels`, `videos`, `media_uploads`, `playlists`, `playlist_items`, `watch_later`, `watch_history`, `video_likes`, `comments`, `comment_likes`, `subscriptions`, `video_reports`, `moderation_audit_logs`, `video_transcripts`, `video_transcript_segments`, `video_ai_artifacts`, `video_ai_jobs`):
   ```powershell
   sqlite3 data/mytube-backup.db ".mode insert" ".output d1-data-export.sql" "SELECT * FROM users;" # repeat per table
   ```
3. **Strip transactions and rebuild FTS5 virtual tables**:
   - D1 rejects explicit `BEGIN TRANSACTION` / `COMMIT` inside SQL import files; execute plain `INSERT OR IGNORE` batches instead.
   - After importing `video_transcripts` and `video_transcript_segments`, repopulate FTS5 indexes:
     ```sql
     DELETE FROM video_transcript_fts;
     INSERT INTO video_transcript_fts (videoId, fullText)
     SELECT videoId, fullText FROM video_transcripts WHERE length(fullText) > 0;

     DELETE FROM video_transcript_segment_fts;
     INSERT INTO video_transcript_segment_fts (videoId, segmentId, startMs, text)
     SELECT videoId, id, startMs, text FROM video_transcript_segments ORDER BY videoId ASC, cueIndex ASC;
     ```
4. **Reset `sqlite_sequence` counters** if `autoincrement` IDs were preserved during import:
   - Verify `SELECT MAX(id)` matches `sqlite_sequence` per table.
5. **Verify counts and FTS5 queries** against local D1 before targeting remote D1.

## 4. Rollback Plan

- Local Node SQLite (`better-sqlite3`) continues to run untouched from `data/mytube.db` and `drizzle/` migrations.
- If a D1 import must be reverted locally, clear `.wrangler/state/v3/d1` and re-run `wrangler d1 migrations apply DB --local`.
- For remote D1 rollback before cutover, use Cloudflare D1 Time Travel (`wrangler d1 time-travel restore`) or recreate the pre-cutover database instance while keeping DNS/traffic on the Node server.
