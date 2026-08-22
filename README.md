# ⚽ Sport Advisor — Football Match Statistics Scanner

A responsive React web app (mobile + desktop) that scans **top-league** football
fixtures starting within the **next 7 days**, computes per-team hit-rate
statistics across up to 8 betting conditions, highlights teams meeting a
configurable threshold, and emails a **daily 06:00 (Asia/Bangkok)** highlight
report via Gmail.

- **Frontend:** Vite + React + TypeScript + Tailwind
- **Backend:** Vercel serverless functions (`/api`)
- **Data:** [API-Football](https://dashboard.api-football.com) (free tier) with
  deterministic mock-data fallback so the app always runs
- **Cache:** Upstash Redis (free tier), refreshed once per day
- **Email:** Gmail SMTP (App Password)
- **Deploy:** GitHub → Vercel auto-deploy, with a once-daily Cron

---

## Leagues scanned

England PL, Spain La Liga, France Ligue 1, Italy Serie A, Scotland Premiership,
Netherlands Eredivisie, Japan J1, USA MLS, Korea K1, Australia A-League, Thai
League 1, Saudi Pro League, Turkey Süper Lig, UEFA Champions/Europa/Conference
League, AFC Champions League. Only the latest season is analysed.

## Scan conditions (OR-matched)

Score in 1st-half · No clean sheet in 1st-half · BTTS Yes · BTTS No · Over 2.5 ·
Under 2.5 · Win corner-kick · Win handicap.

A team qualifies if **any** enabled condition's hit-rate ≥ the threshold
(default **90%**) over the latest **N** matches (default **10**). When bookmaker
odds are available, the metric must also beat the market-implied probability.
Metrics with no free data (often corner/handicap) display **"no data"** and are
excluded from scanning. Clearing the inputs hides all results.

---

## Local development

```powershell
npm install
npm run dev          # http://localhost:5173  (uses mock data — no API needed)
```

To exercise the serverless API + cron locally, install the Vercel CLI:

```powershell
npm i -g vercel
vercel dev           # serves the app + /api/scan + /api/cron/daily
```

Test the daily email/refresh job directly:

```powershell
# create .env from .env.example and fill in credentials first
npm run cron:local
```

---

## Environment variables

Copy `.env.example` → `.env` and fill in:

| Variable | Purpose |
| --- | --- |
| `API_FOOTBALL_KEY` | API-Football key (fixtures/stats). App uses mock data if empty. |
| `SEASON` | Optional season start-year override. |
| `UPSTASH_REDIS_REST_URL` / `..._TOKEN` | Upstash Redis cache (falls back to in-memory). |
| `GMAIL_USER` / `GMAIL_APP_PASSWORD` | Gmail sender (App Password, not login password). |
| `MAIL_TO` | Recipient (defaults to `GMAIL_USER`). |
| `CRON_SECRET` | Bearer token protecting `/api/cron/daily`. |

### Getting the keys

1. **API-Football** — register at <https://dashboard.api-football.com>, verify
   email, copy the API key from the dashboard. Free plan = 100 requests/day
   (the daily cron makes ~1 request per league).

   > ⚠️ **Free-tier limitation:** API-Football's free plan only allows seasons
   > **2022–2024**, so it cannot serve the *current* season's "next 7 days"
   > fixtures. When that happens the app automatically falls back to
   > **football-data.org** (below). Set `API_FOOTBALL_KEY` only if you have a
   > paid plan, or use it with `SEASON=2023` for historical testing. For real
   > current data on the free tier, use `FOOTBALL_DATA_KEY`.
2. **Upstash Redis** — create a database at <https://console.upstash.com>, copy
   the **REST URL** and **REST token**.
3. **Gmail App Password** — Google Account → Security → enable 2-Step
   Verification → **App passwords** → generate a 16-character password.

---

## Deploy to Vercel

1. Push this repo to GitHub.
2. Import the repo at <https://vercel.com/new> (framework auto-detected as Vite).
3. Add all environment variables above in **Project → Settings → Environment
   Variables**.
4. Deploy. Every push to the main branch auto-deploys.
5. The Cron in `vercel.json` runs `/api/cron/daily` at **23:00 UTC = 06:00
   Asia/Bangkok** once per day: it refreshes the cache and sends the email.

> Vercel Cron automatically sends `Authorization: Bearer $CRON_SECRET`, which the
> endpoint verifies.

---

## Daily email

Sent once per day, containing only **today/tomorrow** matches where a team's
win-rate ≥ 90% on handicap full-time, total over, or corner-kick. Two sections:

1. Statistics over the latest 10 matches.
2. Statistics since the current season started (with the actual match count,
   e.g. 7 or 15 matches).

---

## Project structure

```
shared/           # Types, league config, stats engine, mock data, email content
  types.ts
  leagues.ts
  stats.ts
  mockData.ts
  emailContent.ts
api/              # Vercel serverless functions
  scan.ts               # GET /api/scan
  cron/daily.ts         # Daily cron → refresh + email
  lib/
    apiFootball.ts      # Ingestion from API-Football
    cache.ts            # Upstash + in-memory fallback
    dataService.ts      # cache → live → mock resolution
    email.ts            # Gmail sender
  _local/runCron.ts     # `npm run cron:local`
src/              # React frontend
  App.tsx
  components/     # CriteriaPanel, ResultsTable, StreakDots
  lib/useScanData.ts
```

