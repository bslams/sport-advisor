// TheSportsDB integration — free backup source used to fill leagues that the
// main route (football-data.org) does not cover. Requires THESPORTSDB_KEY
// (defaults to the public test key "123"). Provides fixtures + full-time and
// (where available) half-time scores — enough for all 6 scan metrics.
// Docs: https://www.thesportsdb.com/api.php

import { currentSeason, leagueById } from '../../shared/leagues.js';
import { aggregateMetric, outcomeFor } from '../../shared/stats.js';
import {
  H2HMatch,
  MatchResult,
  MetricKey,
  METRIC_KEYS,
  ScanPayload,
  TeamStatRow,
} from '../../shared/types.js';
import { fetchLeagueOdds } from './oddsApi.js';
import { impliedForTeam } from './apiFootball.js';
import { readTsdbLeagueEvents, writeTsdbLeagueEvents } from './cache.js';

function apiKey(): string {
  return process.env.THESPORTSDB_KEY || '123';
}
const base = () => `https://www.thesportsdb.com/api/v1/json/${apiKey()}`;

// API-Football league id → TheSportsDB league id (idLeague from all_leagues.php).
// IDs verified live against the API (Aug 2026).
export const TSDB_LEAGUE_IDS: Record<number, string> = {
  39: '4328', // English Premier League
  140: '4335', // Spanish La Liga
  78: '4331', // German Bundesliga
  61: '4334', // French Ligue 1
  135: '4332', // Italian Serie A
  179: '4330', // Scottish Premiership
  88: '4337', // Dutch Eredivisie
  98: '4633', // Japanese J1 League
  253: '4346', // American Major League Soccer
  188: '4356', // Australian A-League
  296: '4743', // Thai League 1 (Thai Premier League)
  307: '4668', // Saudi Pro League
  203: '4339', // Turkish Süper Lig
  94: '4344', // Portuguese Primeira Liga
  207: '4675', // Swiss Super League
  103: '4358', // Norwegian Eliteserien
  244: '4636', // Finnish Veikkausliiga
  113: '4347', // Swedish Allsvenskan
  144: '4338', // Belgian Pro League
  262: '4350', // Mexican Liga MX
  71: '4351', // Brazilian Serie A
  128: '4406', // Argentinian Primera División
  2: '4480', // UEFA Champions League
  3: '4481', // UEFA Europa League
  848: '5071', // UEFA Europa Conference League
  // South Korean K League 1 (292): TheSportsDB ID 4689 produces incorrect stats — omitted.
  // AFC Champions League: no reliable TheSportsDB id (stays mock) — omitted.
};

export const TSDB_SUPPORTED_LEAGUE_IDS = Object.keys(TSDB_LEAGUE_IDS).map(Number);

interface TsdbEvent {
  idEvent: string;
  dateEvent: string; // YYYY-MM-DD
  strTimestamp?: string | null; // ISO with time (may be null)
  strStatus?: string | null; // "Match Finished" | "Not Started" | ...
  strSeason?: string | null; // e.g. "2026-2027" or "2026" — used to exclude stale prior-season events
  idHomeTeam: string;
  idAwayTeam: string;
  strHomeTeam: string;
  strAwayTeam: string;
  intHomeScore: string | null;
  intAwayScore: string | null;
  intHomeScoreHT?: string | null;
  intAwayScoreHT?: string | null;
}

/** Season strings TheSportsDB expects, e.g. "2026-2027" then "2026". */
function tsdbSeasons(season: number): string[] {
  return [`${season}-${season + 1}`, `${season}`];
}

// Hard ceiling on rounds fetched per league — a full season is well under this
// for every league we scan, so it only bounds worst-case request count.
const MAX_ROUNDS = 40;
// Minimum number of already-finished matches per team we want before we stop
// paging through rounds (covers the "last 10 matches" window with margin).
const TARGET_PLAYED_PER_TEAM = 12;

/**
 * Gather as many events as possible for a league. The free "123" key caps
 * eventsseason at ~15 events TOTAL (league-wide, not per-team) and next/past
 * at ~15 too, so on a busy calendar-year league like MLS (30 teams playing
 * weekly since February) that can leave each team with as little as 1 real
 * match by August — nowhere near enough for a "last 10 matches" stat.
 *
 * `eventsround.php?id=<league>&r=<round>&s=<season>` is NOT subject to that
 * whole-season cap — each call returns that round's full matchday (~13-30
 * events for MLS). We page through rounds 1, 2, 3... merging results, until
 * either a round's fixtures are all still in the future (nothing more to
 * backfill) or most teams already have enough playedmatches, or we hit
 * MAX_ROUNDS as a safety cap. This naturally costs few extra requests early
 * in a season (rounds run out fast) and more for leagues deep into their
 * season (where it matters most).
 */
async function fetchSeasonEvents(
  tsdbLeagueId: string,
  season: number,
  now: Date,
): Promise<TsdbEvent[]> {
  const byId = new Map<string, TsdbEvent>();

  const add = (events: TsdbEvent[] | null | undefined) => {
    for (const e of events ?? []) if (e?.idEvent) byId.set(e.idEvent, e);
  };

  // Seed from the persisted cache (see api/lib/cache.ts) so a normal daily
  // refresh only needs to fetch a couple of NEW rounds instead of redoing
  // the full round-by-round season backfill every time — this is what makes
  // refreshes resilient to the shared free key's rate limit.
  const cached = await readTsdbLeagueEvents(tsdbLeagueId);
  const cacheMatchesSeason = cached && cached.seasonStr.startsWith(`${season}`);
  if (cacheMatchesSeason) add(cached!.events as TsdbEvent[]);

  // The shared free "123" key is rate-limited (HTTP 429, or a Cloudflare
  // block on very bursty traffic) — this is often caused by OTHER users of
  // the same public test key, not just our own request pace. A naive
  // "treat any failed fetch as no data" turns a transient rate-limit into a
  // silent, permanent loss of an entire league's rows (this happened to J1 /
  // K League in production). So: distinguish "rate limited — retry" from
  // "request genuinely returned zero events" and retry the former with
  // backoff instead of giving up.
  const RATE_LIMIT_RETRIES = 2;
  const getEvents = async (url: string): Promise<{ events: TsdbEvent[] | null; limited: boolean }> => {
    for (let attempt = 0; attempt <= RATE_LIMIT_RETRIES; attempt++) {
      try {
        const res = await fetch(url);
        if (res.status === 429 || res.status === 403) {
          if (attempt < RATE_LIMIT_RETRIES) {
            const backoffMs = 2000 * Math.pow(2, attempt); // 2s, 4s, 8s, 16s
            console.warn(`[thesportsdb] rate limited (${res.status}), retrying in ${backoffMs}ms: ${url}`);
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
          console.error(`[thesportsdb] still rate limited after retries, giving up: ${url}`);
          return { events: null, limited: true };
        }
        if (!res.ok) return { events: null, limited: false };
        const json = (await res.json()) as { events?: TsdbEvent[] | null };
        return { events: json.events ?? null, limited: false };
      } catch (err) {
        if (attempt < RATE_LIMIT_RETRIES) {
          const backoffMs = 2000 * Math.pow(2, attempt);
          console.warn(`[thesportsdb] fetch error, retrying in ${backoffMs}ms: ${url}`, err);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        console.warn(`[thesportsdb] fetch failed ${url}`, err);
        return { events: null, limited: false };
      }
    }
    return { events: null, limited: false };
  };

  // Full-season history (best on a paid key; capped on free). Skip if we
  // already have a cached backfill for this league+season — the cached
  // round-pagination data is far more complete than this capped endpoint.
  let seasonStr = cacheMatchesSeason ? cached!.seasonStr : `${season}`;
  if (!cacheMatchesSeason) {
    for (const s of tsdbSeasons(season)) {
      const { events } = await getEvents(`${base()}/eventsseason.php?id=${tsdbLeagueId}&s=${s}`);
      if (events && events.length) {
        add(events);
        seasonStr = s; // remember which format actually has data, for round pagination
        break; // first season format that returns data wins
      }
    }
  }

  // Recent results + upcoming fixtures (free-tier friendly, fills gaps) —
  // cheap, always worth refreshing to pick up newly-scheduled fixtures.
  add((await getEvents(`${base()}/eventspastleague.php?id=${tsdbLeagueId}`)).events);
  add((await getEvents(`${base()}/eventsnextleague.php?id=${tsdbLeagueId}`)).events);

  // Backfill full match history round-by-round — this is what actually
  // rescues leagues (e.g. MLS) where the whole-season cap above leaves teams
  // with almost no real history. If we already have a cached backfill, only
  // resume from the last round we fetched (re-checking it in case more
  // fixtures were added since) instead of starting over from round 1.
  const finishedCount = () => [...byId.values()].filter(isFinished).length;
  const teamCount = () => {
    const ids = new Set<string>();
    for (const e of byId.values()) {
      ids.add(e.idHomeTeam);
      ids.add(e.idAwayTeam);
    }
    return ids.size || 1;
  };

  let round = cacheMatchesSeason ? Math.max(1, cached!.lastRoundFetched) : 1;
  let lastRoundFetched = round - 1;
  let consecutiveEmpty = 0;
  let consecutiveLimited = 0;
  // Circuit breaker: if the key stays rate-limited for several rounds in a
  // row (even after each request's own retry/backoff), the key is clearly
  // exhausted for now — stop burning minutes hammering it for this league
  // and move on to the next one with whatever we already have. The next
  // scheduled refresh will resume via the persisted cache above.
  const MAX_CONSECUTIVE_LIMITED = 3;
  while (round <= MAX_ROUNDS && consecutiveEmpty < 2 && consecutiveLimited < MAX_CONSECUTIVE_LIMITED) {
    // Stop once we already have a comfortable amount of history per team.
    if (finishedCount() >= TARGET_PLAYED_PER_TEAM * teamCount()) break;

    await new Promise((r) => setTimeout(r, 1200));
    const { events, limited } = await getEvents(
      `${base()}/eventsround.php?id=${tsdbLeagueId}&r=${round}&s=${seasonStr}`,
    );
    if (limited) {
      // Rate-limited even after retries — this round's data is unknown, NOT
      // confirmed empty. Do not count it toward "end of season" detection
      // (that would silently truncate/drop the league's history); just move
      // on to the next round so at least later rounds get a chance.
      consecutiveLimited++;
      round++;
      continue;
    }
    consecutiveLimited = 0;
    if (!events || events.length === 0) {
      consecutiveEmpty++;
      round++;
      continue;
    }
    consecutiveEmpty = 0;
    lastRoundFetched = round;
    add(events);

    // Once a round's fixtures haven't kicked off yet, later rounds are all
    // further in the future too — nothing more to backfill from the past.
    const allUpcoming = events.every((e) => eventIso(e) > now.toISOString());
    round++;
    if (allUpcoming) break;
  }
  if (consecutiveLimited >= MAX_CONSECUTIVE_LIMITED) {
    console.warn(
      `[thesportsdb] league ${tsdbLeagueId}: giving up on round pagination after ${MAX_CONSECUTIVE_LIMITED} consecutive rate-limited rounds (resuming next refresh)`,
    );
  }

  const allEvents = [...byId.values()];
  // Persist whatever we gathered (even partial, if we got rate-limited) so
  // the next refresh resumes from here instead of starting over.
  await writeTsdbLeagueEvents(tsdbLeagueId, {
    seasonStr,
    lastRoundFetched: Math.max(lastRoundFetched, cacheMatchesSeason ? cached!.lastRoundFetched : 0),
    events: allEvents,
  });

  return allEvents;
}

function isFinished(ev: TsdbEvent): boolean {
  if (ev.intHomeScore === null || ev.intAwayScore === null) return false;
  const status = (ev.strStatus || '').toLowerCase();
  if (status.includes('finished') || status === 'ft' || status === 'match finished') return true;
  // Some feeds leave status blank but populate scores for played games.
  return status === '' || status === 'null';
}

function eventIso(ev: TsdbEvent): string {
  // TheSportsDB's strTimestamp is UTC but comes WITHOUT a timezone suffix
  // (e.g. "2026-08-23 16:00:00" or "2026-08-23T16:00:00"). `new Date(...)`
  // treats a date-time string with no offset as LOCAL server time, not UTC —
  // on a server whose local tz isn't UTC this silently shifts the kickoff
  // time (e.g. Turkish matches showing 16:00 instead of the correct 23:00
  // Asia/Bangkok). Normalize to a space-free ISO string and force UTC by
  // appending "Z" so it's parsed consistently regardless of server timezone.
  if (ev.strTimestamp) {
    const normalized = ev.strTimestamp.trim().replace(' ', 'T');
    const withZone = /[zZ]|[+-]\d\d:?\d\d$/.test(normalized)
      ? normalized
      : `${normalized}Z`;
    return new Date(withZone).toISOString();
  }
  return new Date(`${ev.dateEvent}T00:00:00Z`).toISOString();
}

function resultsFrom(ev: TsdbEvent, teamIsHome: boolean): Record<MetricKey, boolean | null> {
  const gh = Number(ev.intHomeScore ?? 0);
  const ga = Number(ev.intAwayScore ?? 0);
  const htAvailable = ev.intHomeScoreHT != null && ev.intAwayScoreHT != null;
  const hh = Number(ev.intHomeScoreHT ?? 0);
  const ha = Number(ev.intAwayScoreHT ?? 0);
  const teamHT = teamIsHome ? hh : ha;
  const oppHT = teamIsHome ? ha : hh;
  const teamFT = teamIsHome ? gh : ga;
  const oppFT = teamIsHome ? ga : gh;
  const total = gh + ga;
  const bothScored = gh >= 1 && ga >= 1;
  const team2H = htAvailable ? teamFT - teamHT : null;
  const opp2H = htAvailable ? oppFT - oppHT : null;

  return {
    // 1st-half metrics need HT scores; null (no data) when unavailable.
    score1H: htAvailable ? teamHT >= 1 : null,
    noScore1H: htAvailable ? teamHT === 0 : null,
    cleanSheet1H: htAvailable ? oppHT === 0 : null,
    noCleanSheet1H: htAvailable ? oppHT >= 1 : null,
    // 2nd-half metrics also need HT scores; null (no data) when unavailable.
    score2H: htAvailable ? (team2H as number) >= 1 : null,
    noScore2H: htAvailable ? (team2H as number) === 0 : null,
    cleanSheet2H: htAvailable ? (opp2H as number) === 0 : null,
    noCleanSheet2H: htAvailable ? (opp2H as number) >= 1 : null,
    scoreFT: teamFT >= 1,
    noScoreFT: teamFT === 0,
    cleanSheetFT: oppFT === 0,
    noCleanSheetFT: oppFT >= 1,
    bttsYes: bothScored,
    bttsNo: !bothScored,
    over25: total > 2.5,
    under25: total < 2.5,
  };
}

function emptyHistory(): Record<MetricKey, MatchResult[]> {
  return METRIC_KEYS.reduce(
    (acc, k) => ({ ...acc, [k]: [] as MatchResult[] }),
    {} as Record<MetricKey, MatchResult[]>,
  );
}

/**
 * Build a payload from TheSportsDB. When `onlyLeagueIds` is provided, only those
 * leagues are fetched (used to fill gaps left by the main provider).
 */
export async function buildPayloadFromTheSportsDb(
  now: Date = new Date(),
  onlyLeagueIds?: number[],
): Promise<ScanPayload> {
  const season = currentSeason(now);
  const fromIso = now.toISOString();
  const toDate = new Date(now);
  toDate.setDate(toDate.getDate() + 7);
  const toIso = toDate.toISOString();

  const rows: TeamStatRow[] = [];

  const entries = Object.entries(TSDB_LEAGUE_IDS).filter(
    ([leagueIdStr]) => !onlyLeagueIds || onlyLeagueIds.includes(Number(leagueIdStr)),
  );

  let first = true;
  for (const [leagueIdStr, tsdbId] of entries) {
    // Space out requests to respect the free test key rate limit (this key
    // is shared publicly, so limits can trip even at a modest pace).
    if (!first) await new Promise((r) => setTimeout(r, 2500));
    first = false;

    const leagueId = Number(leagueIdStr);
    const league = leagueById(leagueId);
    if (!league) continue;

    const events = await fetchSeasonEvents(tsdbId, season, now);
    if (events.length === 0) continue;

    interface TeamAgg {
      id: string;
      name: string;
      played: { ev: TsdbEvent; home: boolean }[];
      matchLog: H2HMatch[];
      next?: { fixtureId: number; date: string; opponent: string; home: boolean };
    }
    const teams = new Map<string, TeamAgg>();
    const ensure = (id: string, name: string): TeamAgg => {
      let t = teams.get(id);
      if (!t) {
        t = { id, name, played: [], matchLog: [] };
        teams.set(id, t);
      }
      return t;
    };

    // Events tagged with a prior season's strSeason (e.g. leftover matches
    // from eventspastleague.php, which isn't season-scoped) must be excluded
    // from the "played" history — otherwise a league whose new season just
    // started (1-2 finished matches) can look like it has many more played
    // matches than it actually does this season.
    const currentSeasonStrs = new Set(tsdbSeasons(season));
    const isCurrentSeasonEvent = (ev: TsdbEvent): boolean =>
      !ev.strSeason || currentSeasonStrs.has(ev.strSeason);

    /** Parses TheSportsDB's "2026-2027"/"2026" strSeason into a start-year
     * number for head-to-head display; falls back to the current season. */
    const seasonNumberOf = (ev: TsdbEvent): number => {
      const m = (ev.strSeason ?? '').match(/^(\d{4})/);
      return m ? Number(m[1]) : season;
    };

    for (const ev of events) {
      const home = ensure(ev.idHomeTeam, ev.strHomeTeam);
      const away = ensure(ev.idAwayTeam, ev.strAwayTeam);
      const iso = eventIso(ev);
      if (isFinished(ev)) {
        // matchLog keeps ALL finished events from this league (current +
        // whatever prior-season history the feed returned) — used only for
        // head-to-head display, scoped to this one tournament/league.
        home.matchLog.push({
          fixtureId: Number(ev.idEvent),
          date: iso,
          season: seasonNumberOf(ev),
          homeTeam: ev.strHomeTeam,
          awayTeam: ev.strAwayTeam,
          homeGoals: Number(ev.intHomeScore ?? 0),
          awayGoals: Number(ev.intAwayScore ?? 0),
        });
        away.matchLog.push(home.matchLog[home.matchLog.length - 1]);
        if (!isCurrentSeasonEvent(ev)) continue;
        home.played.push({ ev, home: true });
        away.played.push({ ev, home: false });
      } else if (iso >= fromIso && iso <= toIso) {
        if (!home.next)
          home.next = { fixtureId: Number(ev.idEvent), date: iso, opponent: ev.strAwayTeam, home: true };
        if (!away.next)
          away.next = { fixtureId: Number(ev.idEvent), date: iso, opponent: ev.strHomeTeam, home: false };
      }
    }

    const oddsMap = await fetchLeagueOdds(leagueId);

    for (const t of teams.values()) {
      if (!t.next) continue;
      const played = [...t.played].sort((a, b) => eventIso(b.ev).localeCompare(eventIso(a.ev)));

      // Latest-5 overall W/D/L results (most recent first).
      const form = played.slice(0, 5).map(({ ev, home }) => {
        const gh = Number(ev.intHomeScore ?? 0);
        const ga = Number(ev.intAwayScore ?? 0);
        return outcomeFor(home ? gh : ga, home ? ga : gh);
      });

      const seasonHist = emptyHistory();
      for (const { ev, home } of played) {
        const results = resultsFrom(ev, home);
        for (const k of METRIC_KEYS) {
          seasonHist[k].push({
            fixtureId: Number(ev.idEvent),
            date: eventIso(ev),
            opponent: home ? ev.strAwayTeam : ev.strHomeTeam,
            hit: results[k],
          });
        }
      }

      const lastNHist = emptyHistory();
      for (const k of METRIC_KEYS) lastNHist[k] = seasonHist[k].slice(0, 10);

      const implied = impliedForTeam(oddsMap, t.next, t.name);

      const matchLog = [...t.matchLog].sort((a, b) => b.date.localeCompare(a.date));

      rows.push({
        teamId: Number(t.id),
        teamName: t.name,
        leagueId,
        leagueName: league.name,
        seasonMatchesPlayed: played.length,
        form,
        lastN: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(lastNHist[k], implied[k]) }),
          {} as TeamStatRow['lastN'],
        ),
        season: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(seasonHist[k], implied[k]) }),
          {} as TeamStatRow['season'],
        ),
        matchLog,
        nextFixture: t.next,
      });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    source: 'thesportsdb',
    season,
    rows,
  };
}

