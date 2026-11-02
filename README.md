# MyTube

MyTube is a distraction-free learning space for YouTube playlists. Bring a playlist you already trust, follow its lessons in a clean embedded player, and return to your progress later—without a recommendation feed or comment area around the lesson.

## Features

- Import a YouTube playlist by pasting its URL.
- View playlist videos as an ordered lesson queue with titles, durations, and completion state.
- Use focused playback controls, including previous/next, play/pause, seeking, volume, speed, and fullscreen.
- Mark lessons complete and see progress for each playlist.
- Resume each playlist from the most recently opened lesson.
- Use the responsive interface on desktop, tablet, or mobile.

Playlist lists and progress are stored in the browser's local storage on the current device. MyTube does not require an account or application database, and progress does not sync between browsers or devices. Playback and lesson metadata depend on YouTube's embedded player and an internet connection. Some videos may disallow embedding or may be unavailable; YouTube still controls ads and any end-of-video elements inside its player.

## Requirements

- Node.js **20.19 or newer**, or **22.12 or newer** (the installed Vite version's supported Node range).
- pnpm **10.18.0** (pinned in `package.json`).
- GitHub access to clone the private repository.

## Install and run locally

```bash
git clone https://github.com/SohanKumarB/MyTube.git
cd MyTube
corepack enable
corepack prepare pnpm@10.18.0 --activate
pnpm install --frozen-lockfile
pnpm dev:static
```

Open `http://localhost:3000`. If Corepack is unavailable, install pnpm 10.18.0 with your preferred Node package manager, then run the install and development commands above.

## Useful commands

| Command | Purpose |
| --- | --- |
| `pnpm dev:static` | Run the Vite development server on port 3000 (or the configured `PORT`). |
| `pnpm build:static` | Build the static website into `dist/public/`. |
| `pnpm check` | Run the TypeScript check. |
| `pnpm test` | Run the Vitest test suite. |
| `pnpm dev` | Run the starter's Express development server; the MyTube site itself uses the static command above. |

For a static host, build with `pnpm build:static` and publish the contents of `dist/public/`.

## Project layout

- `client/src/pages/Home.tsx` — playlist library, import form, embedded player, and lesson queue.
- `client/src/lib/youtube.ts` — YouTube playlist URL parsing, iframe API loading, and player types.
- `client/src/lib/playlist.ts` — browser-local playlist and lesson progress types and persistence.
- `client/src/index.css` — responsive interface styling.
- `client/public/` — static assets and the route manifest.
- `server/` and `drizzle/` — retained web starter scaffolding; the current static MyTube site does not require a backend or database.

## License

MIT (see the `license` field in `package.json`).
