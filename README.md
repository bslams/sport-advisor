# âš½ Sport Advisor â€” Football Match Statistics Scanner

A responsive React web app (mobile + desktop) that scans **top-league** football
fixtures starting within the **next 7 days**, computes per-team hit-rate
statistics across up to 8 betting conditions, highlights teams meeting a
configurable threshold, and emails a **daily 06:00 (Asia/Bangkok)** highlight
report via Gmail.

- **Frontend:** Vite + React + TypeScript + Tailwind
- **Backend:** Vercel serverless functions (`/api`)
- **Data:** [API-Football](https://dashboard.api-football.com) â†’ football-data.org
  â†’ football-data.co.uk (free half-time goals for Scotland/Turkey) â†’ TheSportsDB,
  with a deterministic mock-data fallback so the app always runs
- **Cache:** Upstash Redis (free tier), refreshed once per day
- **Email:** Gmail SMTP (App Password)
- **Deploy:** GitHub â†’ Vercel auto-deploy (web + `/api`); the daily email is
  scheduled by **Upstash QStash**, which triggers the GitHub Actions workflow
  `.github/workflows/daily-email-sequential.yml`

---

## Leagues scanned

England PL, England EFL Championship, England EFL Cup, England FA Cup, Spain La Liga, Germany
Bundesliga, France Ligue 1, Italy Serie A,
Scotland Premiership, Netherlands Eredivisie, Portugal Primeira Liga,
Switzerland Super League, Norway Eliteserien, Finland Veikkausliiga, Sweden
Allsvenskan, Belgium Jupiler Pro League, Mexico Liga MX, Brazil SÃ©rie A,
Argentina Liga Profesional, Japan J1, USA MLS, North America Leagues Cup, Korea
K1, China Super League, Australia A-League, Thai League 1,
Saudi Pro League, Turkey SÃ¼per Lig, UEFA Champions/Europa/Conference League, AFC
Champions League, UEFA Nations League (TheSportsDB id 4490; World Cup
qualifiers are not available from the free providers). Only the latest season is analysed.

## Scan conditions (OR-matched)

Score in 1st-half Â· No score in 1st-half Â· Clean sheet 1st-half Â· No clean
sheet in 1st-half Â· Score in full-time Â· No score in full-time Â· Clean sheet
full-time Â· No clean sheet full-time Â· BTTS Yes Â· BTTS No Â· Over 2.5 Â· Under
2.5.

A team qualifies if **any** enabled condition's hit-rate â‰¥ the threshold
(default **90%**) over the latest **N** matches (default **10**). When bookmaker
odds are available (Over/Under 2.5, via The Odds API), the metric must also beat
the market-implied probability. Clearing the inputs hides all results.

## Responsive layout

The app uses a dedicated mobile card view below the Tailwind `lg` breakpoint
(1024px). It is optimized for the iPhone 15 Pro Max logical viewport
(approximately 430px portrait), with touch-friendly filters, qualifying-team
cards, and collapsible metric/head-to-head details. At 1024px and wider, the
existing table-based desktop view remains in use.

---

## Local development

```powershell
npm install
npm run dev          # http://localhost:5173  (uses mock data â€” no API needed)
```

To exercise the real serverless API locally (no Vercel CLI required), run the
lightweight local API server alongside Vite:

```powershell
# create .env from .env.example and fill in credentials first
npm run dev:all       # runs dev:api + dev together (recommended)
```

This starts a local API server on `http://localhost:3001` (proxied by Vite at
`/api/*`) exposing `/api/scan`, `/api/refresh`, and `/api/cron/daily`. You can
also run just the API server on its own:

```powershell
npm run dev:api        # http://localhost:3001  (serves /api/scan, /api/refresh, /api/cron/daily)
```

Alternatively, exercise the actual Vercel functions + cron by installing the
Vercel CLI:

```powershell
npm i -g vercel
vercel dev           # serves the app + /api/scan + /api/cron/daily
```

Force a one-off daily-style refresh (fetch latest + store cache) without starting a server:

```powershell
npm run fetch:latest
```

`npm run dev` by itself uses mock data and a browser reload only reads the
existing cache. Use `npm run dev:all` (or `npm run dev:api`) and call
`http://localhost:3001/api/refresh` to refresh through the local API. The full
refresh can take several minutes because the free providers are rate-limited.
If `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set in `.env`,
the refresh writes to that Redis instance; leave them empty for a local file
cache.

Test the daily email/refresh job directly:

```powershell
# create .env from .env.example and fill in credentials first
npm run cron:local
```

Build & checks:

```powershell
npm run build         # type-check (tsc -b) + production build (vite build)
npm run preview        # preview the production build locally
npm run lint           # type-check only (tsc --noEmit)
```

---

## Environment variables

Copy `.env.example` â†’ `.env` and fill in:

| Variable | Purpose |
| --- | --- |
| `API_FOOTBALL_KEY` | API-Football key (fixtures/stats). App uses mock data if empty. |
| `SEASON` | Optional four-digit season start-year override (for example, `2026`). |
| `FOOTBALL_DATA_KEY` | football-data.org token (current-season EU fallback). |
| `THESPORTSDB_KEY` | TheSportsDB key for the free backup provider (defaults to `123`). Premium keys remove V1 response caps. |
| `THESPORTSDB_V2_KEY` | Optional premium V2 key. Enables the full league-season schedule endpoint during empty-cache bootstrap; a premium `THESPORTSDB_KEY` is reused when this is unset. |
| `THESPORTSDB_MAX_REQUESTS` | Optional per-process TheSportsDB request cap; UEFA jobs default to 10. |
| `THESPORTSDB_H2H_ROUND_REQUESTS_PER_LEAGUE` | Optional per-run previous-season H2H round limit (default 4); unfinished history resumes from Redis on the next run. |
| `THESPORTSDB_BACKFILL_ROUNDS` | Recent rounds rechecked before the current matchweek on every refresh (default 3). |
| `THESPORTSDB_GAP_ROUNDS_PER_RUN` | Older missing current-season rounds backfilled per league per refresh (default 10). |
| `THESPORTSDB_FORCE_ROUNDS_PER_RUN` | Rounds force-updated per league per `force:history` run (default 40 = all). |
| `ODDS_API_KEY` | The Odds API key for market-implied Over/Under 2.5 (optional). |
| `UPSTASH_REDIS_REST_URL` / `..._TOKEN` | Upstash Redis cache (falls back to in-memory). |
| `GMAIL_USER` / `GMAIL_APP_PASSWORD` | Gmail sender (App Password, not login password). |
| `MAIL_TO` | Recipient (defaults to `GMAIL_USER`). |
| `CRON_SECRET` | Bearer token protecting `/api/cron/daily`. |

### Manual TheSportsDB refresh jobs

Targeted TheSportsDB refreshes can be run independently. The raw league cache in
Redis stores every fetched round, so interrupted jobs resume without discarding
existing data:

```bash
npm run refresh:league -- --leagueId=78            # one league
npm run refresh:league -- --leagueId=78 --force    # one league, even if already fetched today
npm run refresh:uefa -- --leagueId=2 --maxRequests=10
npm run refresh:all-leagues                        # every league
npm run refresh:all-leagues -- --force             # every league, even if already fetched today
```

- A league already fetched successfully today (Asia/Bangkok date) is skipped
  without any provider request unless `--force` is given.
- Each refresh rechecks the current matchweek plus the 3 rounds before it, then
  backfills older missing current-season rounds (oldest first, 10 per run).
  Rounds already stored completely in Redis are never requested again. While
  older rounds are still missing, the league stays "incomplete" for today, so
  the next run continues with the next missing round.
- `refresh:all-leagues` processes non-UEFA competitions first, then runs
  Champions League, Europa League, and Conference League sequentially with a
  ten-request cap per competition.
- When TheSportsDB rate-limits or blocks the run (`Cloudflare access challenge`),
  all further TheSportsDB requests in that run are skipped and cached data is
  kept. Wait a few minutes and run the command again; it resumes where it stopped.

### Force-refresh all history (manual job)

Re-fetches **every current-season round up to the upcoming match** for every
TheSportsDB league, even rounds that are already stored. Use it to pick up
corrected scores or to rebuild history from scratch. Each round has a force
flag stored in Redis (with the league's TheSportsDB event cache):

| Flag | Meaning |
| --- | --- |
| `N` | Round not force-updated yet in the current cycle â€” fetched by the next `force:history` run. |
| `Y` | Round already force-updated (all of its matches finished/postponed/cancelled) â€” never fetched again until the flags are reset. |

```bash
npm run force:history                        # all leagues
npm run force:history -- --leagueId=262      # one league (e.g. Liga MX)
npm run force:status                         # show flag-Y rounds and progress per league (no provider requests)
npm run force:reset                          # reset all force flags back to N
npm run force:reset -- --leagueId=262        # reset one league only
```

How it works:

1. `force:history` walks the leagues (non-UEFA first, then UEFA). A league whose
   rounds are all flag `Y` is skipped without any provider request.
2. For every other league it fetches each round with flag `N`, oldest first,
   about one request every 2 seconds. A round is set to flag `Y` once every match
   in it is settled. The round in progress (upcoming match not played yet) is
   fetched but stays `N`; it is not history yet.
3. Progress is saved after every round. If TheSportsDB rate-limits/blocks the
   run, the job stops immediately; run `npm run force:history` again later and
   it continues with the remaining `N` rounds only. Repeat until the summary
   says every league is complete.
4. Stats are recalculated and stored in the scan payload after each league, so
   the website shows the refreshed history right away.
5. Run `npm run force:reset` to start a new force cycle. It only clears the
   flags. Cached matches are kept. Flags also reset automatically when a league
   starts a new season.

### Automatic Facebook social posts

The daily job can publish Facebook Page image posts for fixtures in the
Bangkok service window **12:00 today through 11:59 tomorrow**. Captions and
graphics are generated locally from the cached scan payload.

The Facebook credential must be a Page access token with permission to publish
photos.

For GitHub Actions, add repository secrets for `FACEBOOK_PAGE_ID` and
`FACEBOOK_PAGE_ACCESS_TOKEN`. Add the same Facebook values to Vercel when
using the serverless social endpoint.

### Automatic TikTok posts

TikTok can be enabled alongside Facebook using the Content Posting API. It
publishes the generated match graphic batches as a TikTok photo post. Create a
TikTok developer app, add the Content Posting API, obtain approval for the
`video.publish` scope, and authorize the target TikTok account. TikTok
unaudited apps are restricted to private posts.

Set `TIKTOK_ACCESS_TOKEN`, `TIKTOK_REFRESH_TOKEN`, optional
`TIKTOK_ACCESS_TOKEN_EXPIRES_AT`,
`TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, and `TIKTOK_MEDIA_BASE_URL`, where the latter is the
public deployed URL ending in `/api/social/media` (for example
`https://your-domain.vercel.app/api/social/media`). TikTok pulls the images
from this endpoint, so the URL must be publicly reachable by TikTok. The
optional `TIKTOK_PRIVACY_LEVEL` must be one of the privacy options returned for
the authorized creator. The same settings are needed as GitHub Actions
repository secrets when publishing from the workflow. If the expiry value is
omitted, the first run refreshes the token and stores its expiry automatically.
The access token expires
after 24 hours; the publisher refreshes it automatically and stores the new
token in Upstash Redis (or `.cache/tiktok-token.json` when Redis is not
configured). The refresh token itself is valid for up to one year, after which
TikTok authorization must be repeated.

For the first authorization, add Login Kit to the TikTok app and register this
exact Web redirect URI:

```text
https://sport-advisor.vercel.app/api/tiktok/oauth/callback
```

Set `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` in Vercel, deploy, then open
the following URL while signed in to the TikTok account that should receive the
posts:

```text
https://sport-advisor.vercel.app/api/tiktok/oauth/start
```

The callback exchanges the one-time authorization code and returns the
`access_token` and `refresh_token` once in a no-store response. Copy them into
the GitHub Actions secrets with the same names. Never commit these values or
share the callback response.

#### Public TikTok posts

`TIKTOK_PRIVACY_LEVEL=PUBLIC_TO_EVERYONE` alone is not enough. TikTok only
allows it when:

1. the TikTok account is public (app → Settings and privacy → Privacy →
   *Private account* off), and
2. the developer app has passed the TikTok Content Posting API audit (Direct
   Post). Until then TikTok rejects public posts with
   `unaudited_client_can_only_post_to_private_accounts` and the publisher
   automatically retries as `SELF_ONLY` (private).

Where to set `TIKTOK_PRIVACY_LEVEL`:

| Location | Needed? |
| --- | --- |
| GitHub Actions secret | **Yes** — `social-post.yml` runs the publisher. |
| Vercel env var | Only if you publish through the serverless endpoints; `/api/social/media` only serves images. |
| Local `.env` | For local scripts below. |

If it is unset, the first privacy option TikTok returns for the creator is used
(may be private).

#### Instagram

Requires an Instagram **Business/Creator** account linked to a Facebook Page and a token with instagram_content_publish (a long-lived Page token works).

| Variable | Description |
| --- | --- |
| INSTAGRAM_USER_ID | Instagram business account id (GET /{page-id}?fields=instagram_business_account) |
| INSTAGRAM_ACCESS_TOKEN | Long-lived token with instagram_basic + instagram_content_publish |

Set them in .env and as GitHub Actions secrets. Instagram downloads the JPEG from SOCIAL_MEDIA_BASE_URL (or TIKTOK_MEDIA_BASE_URL). Failures are emailed but do not stop other platforms.

#### Testing X, Threads and Instagram with mock data

```bash
NODE_OPTIONS=--use-system-ca npx tsx api/_local/socialMockPost.ts            # all three
NODE_OPTIONS=--use-system-ca npx tsx api/_local/socialMockPost.ts --only=x   # just X
```

Posts are public and labelled "TEST POST" - delete them afterwards. Threads/Instagram need the deployed `?mock=1` media endpoint.

#### Testing TikTok with mock data

When there are no real matches, use the clearly-labelled mock post
("🧪 TEST POST – sample data"). Delete the test post afterwards.

```bash
# Option A – fully local: renders a 6 s MP4 (ffmpeg from tiktok-audit/) and
# uploads it directly. No deploy needed. Prints the allowed privacy levels.
NODE_OPTIONS=--use-system-ca npx tsx api/_local/tiktokMockLocal.ts

# Option B – live server: TikTok pulls the photo from the deployed
# /api/social/media?mock=1 endpoint. Deploy first, then verify:
curl -s -o /dev/null -w "%{http_code} %{content_type}\n" \
  "https://sport-advisor.vercel.app/api/social/media?date=2026-11-12&batch=0&mock=1"
# expect: 200 image/jpeg   (note: `curl -I` sends HEAD and returns 405)
NODE_OPTIONS=--use-system-ca npx tsx api/_local/tiktokMockPost.ts
```

`NODE_OPTIONS=--use-system-ca` is only needed behind a TLS-intercepting proxy
(`SELF_SIGNED_CERT_IN_CHAIN` errors). In PowerShell use
`$env:NODE_OPTIONS="--use-system-ca"` instead.

Option B requires `sport-advisor.vercel.app` to be a verified URL property in
the TikTok developer portal. Social posting never publishes an empty
(background-only) image: if no match qualifies, the post is skipped.

### Getting the keys

1. **API-Football** â€” register at <https://dashboard.api-football.com>, verify
   email, copy the API key from the dashboard. Free plan = 100 requests/day
   (the daily cron makes ~1 request per league).

   > âš ï¸ **Free-tier limitation:** API-Football's free plan only allows seasons
   > **2022â€“2024**, so it cannot serve the *current* season's "next 7 days"
   > fixtures. When that happens the app automatically falls back to
   > **football-data.org** (below). Set `API_FOOTBALL_KEY` only if you have a
   > paid plan, or use it with `SEASON=2023` for historical testing. For real
   > current data on the free tier, use `FOOTBALL_DATA_KEY`.
2. **Upstash Redis** â€” create a database at <https://console.upstash.com>, copy
   the **REST URL** and **REST token**.
3. **Gmail App Password** â€” Google Account â†’ Security â†’ enable 2-Step
   Verification â†’ **App passwords** â†’ generate a 16-character password.
4. **football-data.org** â€” *optional fixtures fallback* for the Premier League, EFL Championship (`ELC`), La Liga, Bundesliga, Ligue 1, Serie A, Eredivisie, Portugal Primeira Liga, Brazil SÃ©rie A, and UEFA Champions League. Free tier, 10 req/min. Signup: register â†’ get token via email â†’ store as `FOOTBALL_DATA_KEY`.
5. **TheSportsDB** â€” *free backup that fills leagues the above don't cover* (EFL Cup, FA Cup, Scotland, Greece, Switzerland, Norway, Finland, Sweden, Belgium, Mexico, Argentina, J1, MLS, North America Leagues Cup, Chinese Super League, A-League, Thai, Saudi, SÃ¼per Lig, Europa League, Conference League). Public test key `123` works with no signup; a low-cost Patreon key lifts the free-tier caps and returns full-season history. Store as `THESPORTSDB_KEY` (defaults to `123`). North America Leagues Cup passed the latest-five official-source verification. EFL Cup and FA Cup are enabled with their current-season competition mappings; if no 2026-27 fixtures have started, no rows are emitted and stale prior-season matches are excluded. South Korea K1 and AFC Champions League remain configured in the scan list but have no reliable live-provider mapping, so they do not produce live rows. The provider cache keeps the current season for statistics and separately backfills the previous season for head-to-head history, so early-season J1 and Liga MX fixtures can still show prior meetings without inflating current-season counts. Argentina Liga Profesional uses the newest completed round-1 event to detect the active tournament dynamically, because TheSportsDB combines multiple tournaments under one calendar-year season label. TheSportsDB timestamps are normalized as UTC, including its `MM/DD/YYYY HH:mm:ss` response format. For all three UEFA competitions, the app supplements the league APIs with daily event queries and the public round-400 season schedule page: daily queries recover nearby fixtures, while the schedule page recovers qualifying fixtures omitted by the JSON API, including upcoming matches and regardless of which API key is configured. Saudi Pro League and Argentina Liga Profesional also receive bounded daily event reconciliation when the public key is used, because their round endpoints can temporarily report recently completed matches as `NS` with null scores.
6. **football-data.co.uk** â€” *free, no key or signup required.* Supplies real half-time goals (`HTHG`/`HTAG`) for **Scotland (Premiership)** and **Turkey (SÃ¼per Lig)** â€” the two fallback leagues TheSportsDB doesn't provide first-half scores for, so their **Score in 1st-half** / **No clean sheet 1st-half** metrics are no longer blank. It's fully self-contained: historical results come from its current-season file (`mmz4281/<season>/{SC0,T1}.csv`, current season only â€” no prior-season matches are blended in, so early in a new season the sample size is simply however many matches have been played so far) and the upcoming fixture from the shared `fixtures.csv`, both using identical team names. `fixtures.csv` only lists near-term fixtures, so a league is covered here only when its next match is already posted there; otherwise that league gracefully falls back to TheSportsDB (fixture present, but 1st-half metrics show "no data"). Note: its *other* "extra leagues" files (Japan, MLS, etc.) contain full-time goals only â€” no half-time â€” which is why coverage here is limited to Scotland + Turkey.

UEFA qualifying fixtures are tracked separately from the main competition, so rows
display as `UCL qualification`, `UEFA Europa League qualification`, or
`UEFA Europa Conference League qualification`. Main-stage rows retain the full
competition names, and their statistics are not mixed with qualifying results.

---

## Deploy to Vercel

1. Push this repo to GitHub.
2. Import the repo at <https://vercel.com/new> (framework auto-detected as Vite).
3. Add all environment variables above in **Project â†’ Settings â†’ Environment
   Variables**.
4. Deploy. Every push to the main branch auto-deploys.
5. Optional: in **Project → Settings → Functions → Function Region**, choose
   the region closest to your Upstash Redis database (e.g. Singapore `sin1`
   for an Asia database). Uncached `/api/scan` requests spend ~1 s reading
   Redis, so a distant region adds latency.

> The daily email is **not** scheduled by Vercel Cron anymore â€” it's run by
> a QStash-triggered GitHub Actions workflow (see below). The `/api/cron/daily` endpoint still exists and
> can be triggered manually if you want the serverless path.

## Daily email scheduler (QStash → GitHub Actions)

The highlights email runs as
[`.github/workflows/daily-email-sequential.yml`](.github/workflows/daily-email-sequential.yml)
(**Daily email (sequential)**). The workflow has no `on: schedule` (GitHub's
cron is often delayed or skipped); instead an **Upstash QStash** schedule calls
GitHub's `workflow_dispatch` API once a day at **05:30 Asia/Bangkok
(22:30 UTC)**, with retries if GitHub doesn't accept the request.

Manage the schedule from your machine (needs `QSTASH_TOKEN` and
`GITHUB_DISPATCH_TOKEN` in `.env`; see `.env.example`):

```bash
npm run qstash:sync      # create/update the schedule (safe to re-run)
npm run qstash:list      # show schedules with last/next run times
npm run qstash:trigger   # fire the same dispatch once, right now (test)
npm run qstash:delete    # remove the schedule
```

The schedules are defined in
[`api/_local/qstashSchedules.ts`](api/_local/qstashSchedules.ts) — edit
`SCHEDULES` and run `npm run qstash:sync` to change the time or add another
workflow. `GITHUB_DISPATCH_TOKEN` must be a fine-grained PAT limited to this
repo with **Actions: Read and write**; QStash stores it to call GitHub, so
rotate it with a new token + `npm run qstash:sync`.

Each run executes up to **20 jobs strictly one after another**
(`max-parallel: 1`), each on a fresh runner, executing the same self-contained
job as `npm run cron:local` (refresh the match data, then send the Gmail
email). Email delivery occurs only after all configured leagues are marked
complete; once that happens, the remaining jobs skip completed leagues and do
not resend the email.

[`.github/workflows/daily-email.yml`](.github/workflows/daily-email.yml)
(**Daily email**) has no schedule; run it on demand from the **Actions** tab
(**Run workflow**). Both share the `daily-email` concurrency group, so they
never overlap.

To reset only today's provider completion flags without changing cached rows,
matches, or history, run the
[`reset-refresh-status.yml`](.github/workflows/reset-refresh-status.yml)
workflow manually from the **Actions** tab. It runs
`npm run reset:refresh-status`; run `npm run fetch:latest` afterward to retry
all leagues.

Two more manual-only workflows (no schedule; **Actions â†’ select workflow â†’ Run
workflow**) drive the force-history job described above:

| Workflow | Runs | Input |
| --- | --- | --- |
| [`force-history.yml`](.github/workflows/force-history.yml) | `npm run force:history` | Optional `leagueId` (empty = all leagues). Re-run it until the status shows every league complete. |
| [`force-reset.yml`](.github/workflows/force-reset.yml) | `npm run force:reset`, then `npm run force:status` | Optional `leagueId` (empty = reset all leagues). |

To run the force job until it finishes without clicking repeatedly, start
[`force-history-auto.yml`](.github/workflows/force-history-auto.yml)
(**Force refresh history (sequential)**) once. It runs up to 20 jobs strictly
one after another (`max-parallel: 1`), each on a fresh runner. Every job first
checks the force flags in Redis (`npm run force:status`, no provider request):
if no league is `[pending]` it skips; otherwise it runs `npm run force:history`
with at most `roundsPerJob` rounds per league (input, default 10). Optional
input `leagueId` limits it to one league. It has no schedule.

All three share the `force-history` concurrency group, so a reset never runs while a
force refresh is writing the same Redis keys. They need the
`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` secrets so the flags
persist between runs (otherwise the `.cache` folder is carried over with
`actions/cache`, like the daily job).

Because it runs entirely inside the GitHub-hosted runner, it does **not** depend
on the app being deployed â€” you only need the repo and the secrets below.
After a successful social post, `npm run cron:local` records the Bangkok
calendar date and skips another social post on later runs that same day.
`npm run social:local` remains a manual force-publish command.

### Required repository secrets

Add these under **Repo â†’ Settings â†’ Secrets and variables â†’ Actions â†’ New
repository secret** (same values as your `.env`). All are optional except the
Gmail ones needed to actually send mail:

| Secret | Purpose |
| --- | --- |
| `GMAIL_USER` / `GMAIL_APP_PASSWORD` | Gmail sender (App Password). **Required to send.** |
| `MAIL_TO` | Recipient (defaults to `GMAIL_USER`). |
| `API_FOOTBALL_KEY` | API-Football key (optional; paid plan for current season). |
| `FOOTBALL_DATA_KEY` | football-data.org token (current-season EU data). |
| `THESPORTSDB_KEY` | TheSportsDB key (defaults to `123` if unset). |
| `ODDS_API_KEY` | The Odds API key (optional). |
| `SEASON` | Optional four-digit season start-year override (for example, `2026`). |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Optional. If set, the run also updates the cache the website reads from (`/api/scan`), keeping the site in sync with the emailed data. |

If Upstash isn't configured, the workflow persists the provider cache (notably
TheSportsDB's round backfill) between runs via `actions/cache`, so each day only
fetches new rounds â€” this keeps the shared free TheSportsDB key from getting
rate-limited.

### Data loading behavior

- The page reads only the latest stored payload from `/api/scan`.
- `/api/scan` is cached at Vercel's CDN
  (`Cache-Control: public, s-maxage=300, stale-while-revalidate=86400`):
  a response is fresh for 5 minutes, then served stale (still instant) for up
  to a day while the CDN refetches it in the background. So after the daily
  refresh, a visitor may see the previous data once before the new data
  appears. Only successful responses are cached. To check, request
  `/api/scan` twice and look for `x-vercel-cache: HIT`.
- `/api/scan` sends a compact, lossless encoding
  ([shared/payloadCodec.ts](shared/payloadCodec.ts)). The plain payload
  repeats the same match details in every metric's `history` and in each
  team's match logs, which made the JSON ~68 MB, too large for the CDN cache
  (limit: 10 MB per function response). The encoded response is ~5 MB
  (~0.3 MB with brotli). `useScanData` decodes it back to exactly the same
  `ScanPayload`, so all filters, tables, and the email are unchanged. If you
  call `/api/scan` from another client, run its JSON through
  `decodeScanPayload()` (a payload without `wireCodec` passes through
  unchanged).
- It does **not** trigger live provider fetches on page load.
- Live fetching happens only in the daily GitHub Actions job (`cron:local` /
  `refreshPayload`), which stores the new payload in cache (Upstash, when
  configured) and sends the email notification.
- Refreshes also maintain a provider-neutral normalized match cache under
  `.cache/` locally (or in Upstash when configured). It keeps the current and
  immediately previous season, merges new and corrected scores/statuses by
  provider identity, and retains all scheduled events in the next seven days.
  `row.season` and `row.seasonMatchesPlayed` remain current-season-only;
  providers may additionally expose `row.previousSeason` and
  `row.previousSeasonMatchesPlayed`.
- The Reload button is intentionally removed from the UI.

> The `/api/cron/daily` endpoint still verifies the `Authorization: Bearer` token
> against `CRON_SECRET` when that secret is set, so it remains safe to trigger
> manually even though GitHub Actions no longer calls it.

---

## Daily email

Sent once per day, using the same default screen criteria: quality threshold
90%, latest matches 10, minimum completed matches 3, and upcoming within 2
calendar days.
When the provider supplies a current league table, team and opponent names
include their positions as `Team (rank)`; positions are omitted for knockout
rounds or competitions without a league table. A provider-supplied round or
matchday is shown below the next-match date when available.
The email contains four sections:

1. Matches where two opposing teams share a recommendation.
2. Matches where two opposing teams share a recommendation (full current season).
3. Teams and recommendations meeting the criteria over the latest 10 matches.
4. Teams and recommendations meeting the criteria over all current-season matches.
Section 3 shows recommendation percentages as `Metric (latest%:season%)`;
section 4 shows the full-season percentage.
