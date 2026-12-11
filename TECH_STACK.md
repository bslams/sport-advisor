# Sport Advisor — Tech Stack

Football match statistics scanner: a responsive web app plus a daily job that
refreshes data, emails highlights and posts to social media.

---

## Overview

| Layer | Technology |
| --- | --- |
| Language | TypeScript 5.5 (strict), ES modules (`"type": "module"`) |
| Runtime | Node.js 22 (CI), Vercel Node runtime (`@vercel/node`) |
| Frontend | React 18 + Vite 5 + Tailwind CSS 3 |
| Backend | Vercel serverless functions (`/api`) |
| Cache / storage | Upstash Redis (REST), local JSON file fallback |
| Scheduler | Upstash QStash → GitHub Actions `workflow_dispatch` |
| CI / jobs | GitHub Actions (ubuntu-latest, Node 22) |
| Hosting | Vercel (GitHub auto-deploy) |
| Email | Gmail SMTP via Nodemailer (App Password) |
| Image rendering | SVG → PNG with `@resvg/resvg-js`, JPEG via `sharp` |
| Social publishing | Facebook Page, Instagram, Threads, X (Twitter), TikTok |

---

## Frontend

| Tool | Version | Role |
| --- | --- | --- |
| React / React DOM | ^18.3.1 | UI library (`src/main.tsx`, `src/App.tsx`) |
| Vite | ^5.3.3 | Dev server (port 5173) and production build (`dist/`) |
| `@vitejs/plugin-react` | ^4.3.1 | React/JSX support for Vite |
| Tailwind CSS | ^3.4.4 | Utility-first styling; custom colors `qualify` / `fail` |
| PostCSS + Autoprefixer | ^8.4.39 / ^10.4.19 | CSS pipeline (`postcss.config.js`) |

Notes:
- Separate mobile card views below the Tailwind `lg` breakpoint (1024px),
  tuned for a ~430px phone viewport; table view on desktop
  (`src/components/Mobile*.tsx` vs. `ResultsTable.tsx`, `HeadToHeadTable.tsx`).
- Data fetching is a custom hook (`src/lib/useScanData.ts`); no state library.
- The Vite dev server proxies `/api` to the local API server on port 3001.
- `QUALIFY_THRESHOLD` is injected at build time through Vite `define`
  (`__QUALIFY_THRESHOLD__`).
- Static pages: `public/privacy.html`, `public/terms.html` (needed for the
  TikTok app review).

## Backend (serverless API)

Vercel functions in `api/`, using `@vercel/node` request/response types:

| Endpoint | File | Purpose |
| --- | --- | --- |
| `/api/scan` | `api/scan.ts` | Serves the cached scan payload to the web app |
| `/api/cron/daily` | `api/cron/daily.ts` | Daily refresh + email (protected by `CRON_SECRET`) |
| `/api/reset-refresh` | `api/reset-refresh.ts` | Resets the daily refresh status |
| `/api/social` | `api/social.ts` | Triggers social publishing |
| `/api/social/media` | `api/social/media.ts` | Serves generated post images (JPEG via `sharp`) |
| `/api/tiktok/oauth/start`, `/callback` | `api/tiktok/oauth/*` | TikTok OAuth flow |

Shared server logic lives in `server/lib/`, and code shared by the frontend and
the backend lives in `shared/` (types, stats engine, leagues, betting markets,
email content, payload codec, mock data).

`vercel.json` bundles `server/fonts/**` (Noto Sans) into every function so
images render the same everywhere.

### Node built-ins used
`node:fs`, `node:path`, `node:crypto` (HMAC-SHA1 for X OAuth 1.0a),
`node:zlib` (gzip + base64 compression of Redis values), `node:http` (local dev
server), `node:url`, `node:os`, `node:child_process` (local ffmpeg mock only).

## Data providers

The scan falls back through several providers, and uses deterministic mock data
when none is configured.

| Provider | Base URL | Module | Use |
| --- | --- | --- | --- |
| API-Football (api-sports.io) | `v3.football.api-sports.io` | `server/lib/apiFootball.ts` | Main source for fixtures and stats |
| football-data.org | `api.football-data.org` | `server/lib/footballData.ts` | Fixture fallback for the major EU leagues |
| football-data.co.uk | `www.football-data.co.uk` | `server/lib/footballDataCoUk.ts` | Free half-time goals (Scotland, Turkey) |
| TheSportsDB (V1 + optional V2) | `www.thesportsdb.com` | `server/lib/theSportsDb.ts` | Backup source covering the remaining leagues; round-by-round backfill |
| The Odds API | `api.the-odds-api.com` | `server/lib/oddsApi.ts` | Market-implied odds (Over/Under 2.5, Asian handicap) |
| flagcdn.com | `flagcdn.com` | — | Country flag images |

Provider orchestration and normalisation: `server/lib/dataService.ts`.
Rate-limit errors are surfaced as `ProviderRateLimitError`
(`server/lib/rateLimit.ts`).

## Cache and storage

- **Upstash Redis** (`@upstash/redis`, REST API): scan payload, raw TheSportsDB
  event cursors, per-round force-history flags, daily refresh status, social
  post status and TikTok token expiry.
- Values are gzip-compressed and base64-encoded (`server/lib/cache.ts`), and
  the scan payload uses a compact wire codec (`shared/payloadCodec.ts`).
- **Local file fallback** when Upstash isn't configured (`LOCAL_CACHE_FILE`,
  `LOCAL_TSDB_EVENTS_CACHE_FILE`, `LOCAL_MATCH_CACHE_FILE`), persisted between
  GitHub Actions runs with `actions/cache`.

## Email

- **Nodemailer** over Gmail SMTP with a Google App Password
  (`server/lib/email.ts`).
- HTML content built in `shared/emailContent.ts`; preview locally with
  `npm run email:preview`.

## Social publishing and media

| Platform | API | Module |
| --- | --- | --- |
| Facebook Page | Graph API v21.0 (`/photos`, `/feed`) | `server/lib/socialPublisher.ts` |
| Instagram | Graph API | `server/lib/instagramPublisher.ts` |
| Threads | `graph.threads.net` | `server/lib/threadsPublisher.ts` |
| X (Twitter) | `api.x.com`, OAuth 1.0a user context | `server/lib/xPublisher.ts` |
| TikTok | Content Posting API (`open.tiktokapis.com`), OAuth 2 with refresh tokens | `server/lib/tiktokAuth.ts` |

Post images are drawn as SVG, rasterised with **@resvg/resvg-js**, converted
to JPEG with **sharp**, and served from `/api/social/media`. Publish state is
tracked in `server/lib/socialPostStatus.ts`.

## Scheduling and automation

- **Upstash QStash** calls the GitHub REST API (`workflow_dispatch`) once a day
  at 05:30 Asia/Bangkok. Schedules are managed with `npm run qstash:*`
  (`api/_local/qstashSchedules.ts`) and authenticated with a fine-grained
  GitHub PAT. GitHub's own `on: schedule` is not used because its runs are
  often delayed or skipped.
- **GitHub Actions workflows** (`.github/workflows/`):

| Workflow | Purpose |
| --- | --- |
| `daily-email-sequential.yml` | Scheduled run: up to 20 jobs one after another (`max-parallel: 1`) running `npm run cron:local` |
| `daily-email.yml` | On-demand single daily run |
| `social-post.yml` | On-demand social post (`npm run social:local`) |
| `force-history.yml` / `force-history-auto.yml` | Backfill current-season rounds from TheSportsDB |
| `force-reset.yml` | Reset per-round force flags |
| `reset-refresh-status.yml` | Reset the daily refresh completion status |

Workflows share `concurrency` groups so jobs that write the same Redis keys
never overlap, and they cache `node_modules` keyed on `package-lock.json`.

## Dev tooling

| Tool | Version | Role |
| --- | --- | --- |
| TypeScript | ^5.5.3 | Type checking (`npm run lint` = `tsc --noEmit`; `tsc -b` in build) |
| tsx | ^4.16.2 | Runs the TS scripts in `api/_local/` directly (local server, cron, CLIs) |
| concurrently | ^10.0.5 | `npm run dev:all` runs the API and web dev servers together |
| Vercel CLI (optional) | — | `vercel dev` to emulate functions locally |
| ffmpeg-static (local only) | — | TikTok video mock (`api/_local/tiktokMockLocal.ts`) |

There is no test framework, linter (ESLint) or formatter (Prettier) configured.

### TypeScript configs
- `tsconfig.json`: frontend + `shared/` (ES2020, `moduleResolution: bundler`,
  `jsx: react-jsx`, strict, no unused locals/params).
- `tsconfig.node.json`: Vite config.
- `api/tsconfig.json`: API + `server/` + `shared/` with Node types.

## Main npm scripts

| Script | What it does |
| --- | --- |
| `dev` / `dev:api` / `dev:all` | Vite web app, local API server (port 3001), or both |
| `build` / `preview` / `lint` | Production build, preview it, type-check |
| `cron:local` | Full daily job: refresh, email, social post |
| `fetch:latest`, `refresh:*` | One-off data refreshes (all, per league, UEFA) |
| `force:history` / `force:reset` / `force:status` | TheSportsDB history backfill control |
| `email:local` / `email:preview` | Send or preview the email |
| `social:local` | Publish social posts |
| `qstash:sync` / `list` / `delete` / `trigger` | Manage the QStash schedule |
| `redis:cleanup` | Clean up Redis keys |

## Configuration (environment variables)

See `.env.example` for the full list. The groups are:

- **Data:** `API_FOOTBALL_KEY`, `FOOTBALL_DATA_KEY`, `THESPORTSDB_KEY`,
  `THESPORTSDB_V2_KEY`, `ODDS_API_KEY`, `SEASON`, `THESPORTSDB_*` request limits
- **App:** `QUALIFY_THRESHOLD` (default 90)
- **Cache:** `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`
- **Email:** `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `MAIL_TO`
- **Scheduling:** `CRON_SECRET`, `QSTASH_TOKEN`, `QSTASH_URL`,
  `GITHUB_DISPATCH_TOKEN`, `GITHUB_REPO`, `GITHUB_DISPATCH_REF`
- **Social:** `FACEBOOK_*`, `INSTAGRAM_*`, `THREADS_*`, `X_*`, `TIKTOK_*`,
  `SOCIAL_POST_API_*`, `SOCIAL_MEDIA_BASE_URL`

## Architecture at a glance

```
  Upstash QStash (daily, 05:30 ICT)
        │  workflow_dispatch
        ▼
  GitHub Actions ── npm run cron:local
        │  fetch ─► API-Football / football-data.org / football-data.co.uk
        │           TheSportsDB / The Odds API
        │  compute stats (shared/stats.ts)
        ├─► Upstash Redis (gzip cache) ◄── /api/scan ◄── React web app
        ├─► Gmail SMTP (Nodemailer) ─► daily highlights email
        └─► Social: Facebook · Instagram · Threads · X · TikTok
                    images: SVG ─► resvg ─► sharp ─► /api/social/media

  GitHub push ─► Vercel: static site (dist/) + serverless /api functions
```
