# Sport Advisor workflow answers

## 1. Application workflow and provider sequence

The app has two different data paths:

- **Normal page load:** the browser calls `/api/scan`. `api/scan.ts` calls
  `getPayload()`, which only reads the last cached payload. It does not call
  sports providers on every page load. If no cache exists, it returns
  deterministic mock data.
- **Live refresh:** `npm run cron:local`, the GitHub Actions job, or the
  `/api/cron/daily` endpoint calls `refreshPayload()`. This is the path that
  contacts providers.

The live refresh sequence is:

1. `npm run cron:local` starts `tsx api/_local/runCron.ts`.
2. `api/_local/loadEnv.ts` loads the project `.env` file before the other
   modules use environment variables.
3. `runCron.ts` creates one `now` timestamp and calls
   `refreshPayload(now)`.
4. `refreshPayload()` calls `buildLive(now)`, which selects and combines data
   in this order:

   - **API-Football** is the primary source when `API_FOOTBALL_KEY` exists and
     it returns rows. It requests the current season for all 32 configured
     leagues.
   - If API-Football is not selected because its key is missing, it returns
     zero rows, or its plan rejects the requested season, and
     `FOOTBALL_DATA_KEY` exists, **football-data.org** becomes the primary
     source for its supported competitions. Other API-Football errors are
     rethrown and cause the refresh-level mock fallback.
   - **football-data.co.uk** supplements uncovered Scotland and Turkey rows
     with real half-time scores. It is used only for leagues not already
     covered by the primary payload.
   - **TheSportsDB** fills any remaining uncovered leagues. It also supplies
     UEFA qualification rows when the primary source supplied only the UEFA
     main stage.
   - If no live source produces rows, the application uses deterministic
     **mock data**.

   This is conditional fallback logic; a normal run does **not** necessarily
   call every sports provider. API-Football and football-data.org are primary
   alternatives, while football-data.co.uk and TheSportsDB are supplements.

5. Each provider builder converts its raw matches into one row per team:

   - finished current-season matches become the statistics history;
   - the previous season is used only for head-to-head (`matchLog`) history;
   - the earliest non-finished fixture in the next seven days becomes the
     team's `nextFixture`;
   - the provider's tournament phase/round is retained;
   - the 16 metrics are aggregated for the latest 10 matches and the whole
     current season;
   - standings are used for ranks only when the fixture is in a rankable
     league/group stage;
   - optional market probabilities from The Odds API are attached to the
     upcoming fixture.

6. `refreshPayload()` writes the final payload to the cache:

   - Upstash Redis when both Redis environment variables are configured;
   - otherwise the local file cache. The GitHub workflow sets
     `.cache/scan-payload.json` and `.cache/tsdb-events.json` so Actions cache
     can preserve them between runs.

7. `runCron.ts` prints the source, row count, and email subject, then calls
   `sendDailyEmail()`. Gmail SMTP sends the message when
   `GMAIL_USER` and `GMAIL_APP_PASSWORD` exist; otherwise sending is skipped
   with a `missing-credentials` result.

## 2. What each provider looks up by tournament, round, and upcoming event

The backend uses a rolling `now` to `now + 7 days` window for scan fixtures.
The email selection is narrower: its default report includes fixtures within
the next two local calendar days.

### API-Football

- **Tournament identifier:** the API-Football league ID from `shared/leagues.ts`
  (for example, `39` for Premier League, `2` for Champions League).
- **Current tournament data:** one request per configured league:
  `GET https://v3.football.api-sports.io/fixtures?league=<leagueId>&season=<season>`.
  This returns the season's finished and scheduled fixtures; the app does not
  call a round-specific endpoint.
- **Previous tournament data:** the same endpoint with `season=<season-1>`.
  These finished matches are added only to head-to-head history, never to the
  current-season percentages.
- **Upcoming event:** the returned fixtures are filtered locally to the next
  seven days, and the earliest upcoming fixture is selected for each team.
- **Round/phase:** `fixture.league.round` is retained. UEFA values such as
  qualification or play-offs are separated from the main competition.
- **Table/ranking:** when the upcoming event is a rankable league/group-stage
  fixture, the app calls
  `GET /standings?league=<leagueId>&season=<season>`.

### football-data.org

- **Tournament identifier:** a football-data.org competition code. The current
  map covers `PL`, `PD`, `BL1`, `SA`, `FL1`, `DED`, `PPL`, `BSA`, and `CL`.
- **Current tournament data:** normally
  `GET /v4/competitions/<code>/matches` for the current competition season.
  The code also tries `?season=<season>` if needed.
- **Previous tournament data:**
  `GET /v4/competitions/<code>/matches?season=<season-1>`, used only for
  head-to-head history.
- **Upcoming event:** all returned matches are filtered locally to the next
  seven days; the earliest event per team is selected.
- **Round/phase:** the provider's `matchday` and `stage` fields are used for
  the displayed round and for separating UEFA qualification from the main
  stage. There is no separate round API call.
- **Table/ranking:** when needed,
  `GET /v4/competitions/<code>/standings` supplies team positions.

Requests are serialized with delays because the free tier is limited to about
10 requests per minute. HTTP 429 responses are retried with the provider's
`Retry-After` value.

### football-data.co.uk

- **Tournament identifier:** division code `SC0` for Scotland Premiership or
  `T1` for Turkey Süper Lig.
- **Current tournament data:** one result CSV per target league:
  `https://www.football-data.co.uk/mmz4281/<seasonFolder>/<div>.csv`.
  These files contain full-time and, where available, half-time goals.
- **Previous tournament data:** the previous season's CSV is loaded only for
  head-to-head history.
- **Upcoming event:** one shared
  `https://www.football-data.co.uk/fixtures.csv` file is downloaded, filtered
  by `Div`, and then restricted locally to the next seven days. Team names are
  matched exactly between the result and fixture files.
- **Round/table:** this source does not provide a round or standings lookup
  used by the app. It is a targeted half-time-data supplement, not the
  general provider for all 32 competitions.

### TheSportsDB

- **Tournament identifier:** the app maps 30 of its 32 configured leagues to
  TheSportsDB `idLeague` values. South Korea K League 1 and AFC Champions
  League have no reliable mapping in this code and are not supplied by this
  provider.
- **Season lookup:** when the per-league cache has no current-season
  backfill, it tries:
  `eventsseason.php?id=<tsdbLeagueId>&s=<season>-<season+1>` and then the
  shorter `<season>` format.
- **Recent/upcoming lookup:** it always refreshes:

  - `eventspastleague.php?id=<tsdbLeagueId>`
  - `eventsnextleague.php?id=<tsdbLeagueId>`

  These are merged with the season data. Events with a previous
  `strSeason` can remain in head-to-head history, but are excluded from the
  current-season statistics.

- **Round lookup:** the main backfill uses
  `eventsround.php?id=<tsdbLeagueId>&r=<round>&s=<seasonString>`.

  - most leagues use rounds `1` through `40`;
  - UEFA competitions use round `400` for qualification, followed by rounds
    `1` through `40`;
  - North America Leagues Cup starts with round `0`, followed by rounds
    `1` through `40`.

  The code stops after two consecutive empty rounds, when a round is entirely
  in the future, or at the safety limit. The last successful round is cached,
  so later refreshes normally recheck/resume instead of downloading the whole
  season again. UEFA round `400` is revisited on every refresh so new
  qualifying fixtures are found.

- **UEFA recovery:** for Champions League, Europa League, and Conference
  League, the public key also triggers daily queries:
  `eventsday.php?d=<YYYY-MM-DD>&l=<tsdbLeagueId>` for a recent/upcoming date
  range. The code additionally reads the public season schedule page with
  `r=400` and, for incomplete upcoming rows, fetches the individual event page
  to recover teams and kickoff time.

- **Previous-season head-to-head:** if a team has an upcoming fixture and its
  current season lacks enough meetings, the previous season is loaded with
  `eventsseason.php` and paged by `eventsround.php` into a separate H2H cache.
  These matches are displayed as H2H only and never inflate current-season
  metric counts.

- **Table/ranking:** when the upcoming event is a rankable main-stage fixture,
  the app calls
  `lookuptable.php?l=<tsdbLeagueId>&s=<seasonString>`. Cups and UEFA
  qualification rows do not receive league-table ranks.

TheSportsDB requests are spaced and retried because the public key `123` is
shared and frequently rate-limited.

### The Odds API

This is optional and is called from each provider builder only when
`ODDS_API_KEY` exists and the league has a configured sport key. The request is:

`GET https://api.the-odds-api.com/v4/sports/<sportKey>/odds?apiKey=<key>&regions=eu&markets=totals&oddsFormat=decimal`

It returns odds for the provider's available events, not a round-specific
schedule. The app normalizes home/away team names, finds the selected
`nextFixture`, and derives vig-free implied probabilities for Over/Under 2.5.
If no matching odds exist, the implied probability is `null` and the normal
threshold check is used.

## 3. What happens when `npm run cron:local` executes

`package.json` defines the command as:

```text
npm run cron:local
=> tsx api/_local/runCron.ts
```

It is a one-shot command and starts immediately when invoked; it is not a
daemon and does not wait for a scheduled time. Its runtime behavior is:

1. Load `.env`.
2. Fetch and build the live payload through the provider sequence above.
3. Save the payload and the TheSportsDB round/event cache.
4. Print a line similar to:

   ```text
   Built payload: source=<source>, rows=<count>
   Subject: <generated email subject>
   ```

5. Send the daily email through Gmail, or print a warning and skip the send
   when Gmail credentials are missing.
6. Exit successfully when the refresh and email step complete. An uncaught
   refresh/email error is printed and exits the process with status `1`.

Because provider calls are serial, rate-limited, retried, and sometimes
backfill many rounds, a live run can take several minutes. With no configured
Upstash Redis, the local file cache is normally under the operating system
temporary directory unless `LOCAL_CACHE_FILE` and
`LOCAL_TSDB_EVENTS_CACHE_FILE` override those paths.

The automated schedule is separate from the command itself. GitHub Actions
`.github/workflows/daily-email.yml` runs the same refresh-and-email job every
day at **23:00 UTC**, which is **06:00 Asia/Bangkok**. It can also be started
manually with **Run workflow**. There is no active Vercel Cron entry in
`vercel.json`.
