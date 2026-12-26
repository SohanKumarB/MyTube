# Deploying MyTube to Cloudflare

MyTube ships in two editions. This repository deploys both:

| Edition | What runs | Where it can run |
|---|---|---|
| **Static front-end** (this default) | The full UI. **Study Mode works 100%** — playlist learning, progress, resume, Zen mode. Server-backed pages (feed, upload, studio, comments) show a friendly "needs the full server" notice. | **Cloudflare Pages** — free, global, ~5-minute setup |
| **Full stack** | Everything above **plus** uploads, accounts, playlists, comments, moderation, AI features (Express + SQLite server). | Any Node.js host (Render, Fly.io, Railway, a VPS), optionally fronted by Cloudflare CDN — see [TECHNICAL.md](TECHNICAL.md), *Production & Deployment Checklist* |

The static edition works because **Study Mode was deliberately built
client-side**: it talks only to YouTube's official embed player and stores
your progress in your own browser (localStorage). Nothing else is required.

---

## What you need

- A [Cloudflare account](https://dash.cloudflare.com/sign-up) (free)
- This repository on GitHub (`SohanKumarB/MyTube`)
- Node 22 + pnpm 10 locally if you want to preview first (`corepack enable`)

---

## Path A — Cloudflare dashboard (connect to GitHub, ~5 minutes)

1. Go to the Cloudflare dashboard → **Workers & Pages** → **Create** →
   **Pages** tab → **Connect to Git**.
2. Authorize GitHub and pick the **`SohanKumarB/MyTube`** repository.
3. In the build settings:
   - **Production branch:** `main`
   - **Framework preset:** *None* (or *Vite* if offered)
   - **Build command:** `pnpm build:static`
   - **Build output directory:** `dist/public`
   - **Environment variable:** add `NODE_VERSION` = `22`
     (pnpm is picked up automatically from `packageManager` in package.json)
4. Click **Save and Deploy**. First build takes ~2 minutes.
5. You get a live URL like `https://mytube.pages.dev`. Open **`/study`** on it
   and start learning.

Every future push to `main` redeploys automatically. Pull requests get their
own preview URLs.

> The repository already contains `wrangler.toml` (project name
> `mytube`, output `dist/public`) and `client/public/_headers` (asset caching
> + security headers), so the settings above are all Cloudflare needs.
> SPA routing (`/study`, `/watch/...`) works automatically — Pages serves
> `index.html` for unknown paths because the build has no `404.html`.

---

## Path B — GitHub Actions (auto-deploy, needs 2 secrets)

A workflow already exists at
`.github/workflows/deploy-cloudflare.yml`. On every push to `main` it builds
the static front-end and runs `wrangler pages deploy`. One-time setup:

### 1. Create an API token

1. Cloudflare dashboard → click your avatar → **My Profile** → **API Tokens** →
   **Create Token** → **Create Custom Token**.
2. Permissions: **Account → Cloudflare Pages → Edit**
   (plus **Account → Account Settings → Read** if offered).
3. (Optional) Zone Resources: leave as *All zones* / not required for Pages.
4. Create and **copy the token now** — it is shown only once.

### 2. Find your Account ID

Dashboard → **Workers & Pages** → overview page → right sidebar →
**Account ID** (32 hex characters). Copy it.

### 3. Add the secrets to GitHub

GitHub repository → **Settings** → **Secrets and variables** → **Actions** →
**New repository secret** — add both:

| Name | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | the token from step 1 |
| `CLOUDFLARE_ACCOUNT_ID` | the ID from step 2 |

> Never paste secrets into chat, code, or issues — only into GitHub's
> secret store.

### 4. Deploy

Push to `main` (or open the **Actions** tab → *Deploy to Cloudflare Pages* →
**Run workflow**). The workflow:

1. Installs pnpm via corepack + Node 22 (cached)
2. `pnpm install --frozen-lockfile`
3. `pnpm build:static`
4. Creates the Pages project `mytube` on first run (idempotent)
5. `wrangler pages deploy dist/public --project-name=mytube`

---

## Verifying the deployment

- Open `https://<your-project>.pages.dev/` — home page renders.
- Open `/study` — paste any YouTube playlist URL; playback, lesson list,
  progress %, resume, and Zen mode all work.
- Static mode notice: on any server-backed page (e.g. `/playlists`) you'll
  see one toast: *"Static preview: Study Mode works fully…"* — that is
  expected; it appears because those features need the full edition.

## Testing locally before deploying

```bash
corepack enable
pnpm install
pnpm build:static
pnpm dlx wrangler pages dev dist/public   # local Pages simulator
```

## Upgrading later

- Want the **full platform on Cloudflare** (uploads, accounts, comments)?
  That means porting the server to **Workers + D1 (database) + R2 (media)** —
  a tracked follow-up project; the client code would not change.
- Want the **full platform on a Node host** with Cloudflare in front?
  Deploy with `pnpm build && pnpm start` on Render/Fly/Railway, point a
  Cloudflare-proxied DNS record at it, and set `TRUST_PROXY=1` (see
  TECHNICAL.md checklist). No code changes needed.
