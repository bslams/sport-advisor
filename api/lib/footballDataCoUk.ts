// football-data.co.uk integration — FREE, no-key CSV source that provides
// HALF-TIME goals (HTHG/HTAG) for leagues TheSportsDB can't supply first-half
// data for. Its main-league result files include the `HTHG,HTAG,HTR` columns
// (unlike its "extra leagues" files, which only carry full-time goals), so we
// use it specifically to power the "Score in 1st-half" and "No clean sheet
// 1st-half" metrics for Scotland, Greece and Turkey — the fallback leagues
// it actually covers with half-time data.
//
// It is fully self-contained: historical results come from the season files
// (mmz4281/<YYYY>/<DIV>.csv) and the upcoming fixture comes from the shared
// fixtures.csv, both using identical team names — so no cross-source team
// matching is needed. Docs/notes: https://www.football-data.co.uk/notes.txt

import { currentSeason, leagueById } from '../../shared/leagues.js';
import { aggregateMetric, outcomeFor } from '../../shared/stats.js';
import {
  H2HMatch,
  MatchResult,
  MetricKey,
  METRIC_KEYS,
  NormalizedMatch,
  ScanPayload,
  TeamStatRow,
} from '../../shared/types.js';
import { fetchLeagueOdds } from './oddsApi.js';
import { impliedForTeam } from './apiFootball.js';
import { fetchWithRateLimit } from './rateLimit.js';

const BASE = 'https://www.football-data.co.uk';

// API-Football league id → football-data.co.uk division code (only the leagues
// whose main result files carry half-time goals AND that our other free
// sources don't already cover with HT).
const DIV_CODES: Record<number, string> = {
  144: 'B1', // Belgium Jupiler Pro League
  179: 'SC0', // Scotland Premiership
  197: 'G1', // Greece Super League
  203: 'T1', // Turkey Süper Lig
};

const TSDB_LEAGUE_IDS: Record<number, string> = {
  144: '4338', // Belgian Pro League
  179: '4330', // Scottish Premiership
  197: '4336', // Greek Super League
  203: '4339', // Turkish Süper Lig
};

export const FDCOUK_SUPPORTED_LEAGUE_IDS = Object.keys(DIV_CODES).map(Number);

function normalizedTeamName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function roundLookupKey(home: string, away: string, dateIso: string): string[] {
  const homeKey = normalizedTeamName(home);
  const awayKey = normalizedTeamName(away);
  const day = dateIso.slice(0, 10);
  return [
    `${homeKey}|${awayKey}|${day}`,
    `${awayKey}|${homeKey}|${day}`,
    `${homeKey}|${awayKey}`,
    `${awayKey}|${homeKey}`,
  ];
}

async function fetchTsdbRoundMap(
  leagueId: number,
  now: Date,
): Promise<Map<string, string | number>> {
  const tsdbLeagueId = TSDB_LEAGUE_IDS[leagueId];
  if (!tsdbLeagueId) return new Map();

  try {
    const res = await fetchWithRateLimit(
      `https://www.thesportsdb.com/api/v1/json/${process.env.THESPORTSDB_KEY?.trim() || '123'}/eventsnextleague.php?id=${tsdbLeagueId}`,
    );
    if (!res.ok) {
      console.warn(`[football-data.co.uk] TheSportsDB round lookup failed for ${leagueId} → ${res.status}`);
      return new Map();
    }

    const json = (await res.json()) as { events?: Array<{ strHomeTeam?: string | null; strAwayTeam?: string | null; dateEvent?: string | null; intRound?: string | number | null }> };
    const byKey = new Map<string, string | number>();
    const cutoff = new Date(now);
    cutoff.setUTCDate(cutoff.getUTCDate() + 7);

    for (const event of json.events ?? []) {
      const home = event.strHomeTeam?.trim();
      const away = event.strAwayTeam?.trim();
      const date = event.dateEvent?.trim();
      const round = event.intRound ?? undefined;
      if (!home || !away || !date || round === undefined) continue;
      const eventDate = new Date(`${date}T12:00:00Z`);
      if (Number.isNaN(eventDate.getTime())) continue;
      if (eventDate < now || eventDate > cutoff) continue;
      for (const key of roundLookupKey(home, away, eventDate.toISOString())) {
        byKey.set(key, round);
      }
    }
    return byKey;
  } catch (err) {
    console.warn(`[football-data.co.uk] TheSportsDB round lookup failed for ${leagueId}`, err);
    return new Map();
  }
}

/** football-data.co.uk season folder, e.g. start year 2026 → "2627". */
function seasonFolder(startYear: number): string {
  const a = String(startYear % 100).padStart(2, '0');
  const b = String((startYear + 1) % 100).padStart(2, '0');
  return `${a}${b}`;
}

/**
 * European season start year for `now`, independent of the app's calendar-year
 * `currentSeason()`. Seasons run Aug→May, so Jul onward belongs to the season
 * starting this year; earlier months belong to the season that started last
 * year (e.g. Feb 2026 → 2025/26 → folder "2526").
 */
function seasonStartYear(now: Date): number {
  const y = now.getUTCFullYear();
  return now.getUTCMonth() >= 6 ? y : y - 1;
}

async function fetchText(url: string): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithRateLimit(url);
      if (res.status === 429 || res.status === 403) {
        console.warn(`[football-data.co.uk] rate-limited; skipping ${url}`);
        return null;
      }
      if (res.status === 404) return null; // season/file not published (yet)
      if (!res.ok) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        console.warn(`[football-data.co.uk] ${url} → ${res.status}`);
        return null;
      }
      return await res.text();
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      console.warn(`[football-data.co.uk] fetch failed ${url}`, err);
      return null;
    }
  }
  return null;
}

interface Csv {
  header: string[];
  rows: string[][];
}

/**
 * Minimal CSV parser sufficient for football-data.co.uk files: comma-separated
 * with no quoted fields containing commas (team/referee names and odds never
 * contain commas). Strips a leading BOM and trailing CR, and drops blank lines.
 */
function parseCsv(text: string): Csv {
  const lines = text.replace(/^\uFEFF/, '').split('\n');
  const nonEmpty = lines.map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '');
  if (nonEmpty.length === 0) return { header: [], rows: [] };
  const header = nonEmpty[0].split(',').map((h) => h.trim());
  const rows = nonEmpty.slice(1).map((l) => l.split(','));
  return { header, rows };
}

/** Builds a name→index lookup for a CSV header. */
function indexer(header: string[]): (name: string) => number {
  const map = new Map(header.map((h, i) => [h, i] as const));
  return (name: string) => map.get(name) ?? -1;
}

/** Stable positive integer id derived from a match's identity (no numeric id exists). */
function synthId(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h | 0) || 1;
}

/** Offset (ms) of an IANA time zone at a given instant. */
function tzOffsetMs(instant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p = Object.fromEntries(
    dtf.formatToParts(instant).map((x) => [x.type, x.value] as const),
  ) as Record<string, string>;
  const asUTC = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
  return asUTC - instant.getTime();
}

/**
 * Convert a football-data.co.uk date/time (UK wall-clock, Europe/London) into a
 * UTC ISO string, handling BST/GMT correctly. `dateStr` is dd/mm/yy(yy);
 * `timeStr` is HH:MM (defaults to midday when absent so ordering-only uses of
 * played matches are unaffected by the exact kickoff).
 */
function toUtcIso(dateStr: string, timeStr: string | undefined): string | null {
  const m = dateStr.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  let year = Number(m[3]);
  if (year < 100) year += 2000;

  let hh = 12;
  let mi = 0;
  const t = (timeStr ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (t) {
    hh = Number(t[1]);
    mi = Number(t[2]);
  }

  const guess = Date.UTC(year, month - 1, day, hh, mi);
  if (Number.isNaN(guess)) return null;
  const offset = tzOffsetMs(new Date(guess), 'Europe/London');
  return new Date(guess - offset).toISOString();
}

interface Played {
  id: number;
  dateIso: string;
  home: string;
  away: string;
  fthg: number;
  ftag: number;
  hthg: number | null;
  htag: number | null;
}

/** Parse one season's result file into finished matches (with half-time goals). */
function parseSeasonResults(csv: Csv, div: string): Played[] {
  const idx = indexer(csv.header);
  const iDate = idx('Date');
  const iTime = idx('Time');
  const iHome = idx('HomeTeam');
  const iAway = idx('AwayTeam');
  const iFthg = idx('FTHG');
  const iFtag = idx('FTAG');
  const iHthg = idx('HTHG');
  const iHtag = idx('HTAG');
  if (iDate < 0 || iHome < 0 || iAway < 0 || iFthg < 0 || iFtag < 0) return [];

  const out: Played[] = [];
  for (const cols of csv.rows) {
    const home = (cols[iHome] ?? '').trim();
    const away = (cols[iAway] ?? '').trim();
    const fthg = Number(cols[iFthg]);
    const ftag = Number(cols[iFtag]);
    if (!home || !away || cols[iFthg] === '' || cols[iFtag] === '') continue;
    if (Number.isNaN(fthg) || Number.isNaN(ftag)) continue; // not a played match

    const dateIso = toUtcIso(cols[iDate] ?? '', iTime >= 0 ? cols[iTime] : undefined);
    if (!dateIso) continue;

    const htHomeRaw = iHthg >= 0 ? cols[iHthg] : undefined;
    const htAwayRaw = iHtag >= 0 ? cols[iHtag] : undefined;
    const hthg =
      htHomeRaw !== undefined && htHomeRaw !== '' && !Number.isNaN(Number(htHomeRaw))
        ? Number(htHomeRaw)
        : null;
    const htag =
      htAwayRaw !== undefined && htAwayRaw !== '' && !Number.isNaN(Number(htAwayRaw))
        ? Number(htAwayRaw)
        : null;

    out.push({
      id: synthId(`${div}|${cols[iDate]}|${home}|${away}`),
      dateIso,
      home,
      away,
      fthg,
      ftag,
      hthg,
      htag,
    });
  }
  return out;
}

function resultsFrom(m: Played, teamIsHome: boolean): Record<MetricKey, boolean | null> {
  const total = m.fthg + m.ftag;
  const bothScored = m.fthg >= 1 && m.ftag >= 1;
  const htAvailable = m.hthg !== null && m.htag !== null;
  const teamHT = teamIsHome ? m.hthg : m.htag;
  const oppHT = teamIsHome ? m.htag : m.hthg;
  const teamFT = teamIsHome ? m.fthg : m.ftag;
  const oppFT = teamIsHome ? m.ftag : m.fthg;
  const team2H = htAvailable ? (teamFT as number) - (teamHT as number) : null;
  const opp2H = htAvailable ? (oppFT as number) - (oppHT as number) : null;

  return {
    score1H: htAvailable ? (teamHT as number) >= 1 : null,
    noScore1H: htAvailable ? (teamHT as number) === 0 : null,
    cleanSheet1H: htAvailable ? (oppHT as number) === 0 : null,
    noCleanSheet1H: htAvailable ? (oppHT as number) >= 1 : null,
    score2H: htAvailable ? (team2H as number) >= 1 : null,
    noScore2H: htAvailable ? (team2H as number) === 0 : null,
    cleanSheet2H: htAvailable ? (opp2H as number) === 0 : null,
    noCleanSheet2H: htAvailable ? (opp2H as number) >= 1 : null,
    win1H: htAvailable ? teamHT > oppHT : null,
    loss1H: htAvailable ? teamHT < oppHT : null,
    win2H: htAvailable ? (team2H as number) > (opp2H as number) : null,
    loss2H: htAvailable ? (team2H as number) < (opp2H as number) : null,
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

interface Upcoming {
  id: number;
  dateIso: string;
  home: string;
  away: string;
}

/** Parse the shared fixtures.csv, keeping only the requested division's rows. */
function parseFixtures(csv: Csv, div: string): Upcoming[] {
  const idx = indexer(csv.header);
  const iDiv = idx('Div');
  const iDate = idx('Date');
  const iTime = idx('Time');
  const iHome = idx('HomeTeam');
  const iAway = idx('AwayTeam');
  if (iDiv < 0 || iDate < 0 || iHome < 0 || iAway < 0) return [];

  const out: Upcoming[] = [];
  for (const cols of csv.rows) {
    if ((cols[iDiv] ?? '').trim() !== div) continue;
    const home = (cols[iHome] ?? '').trim();
    const away = (cols[iAway] ?? '').trim();
    if (!home || !away) continue;
    const dateIso = toUtcIso(cols[iDate] ?? '', iTime >= 0 ? cols[iTime] : undefined);
    if (!dateIso) continue;
    out.push({ id: synthId(`${div}|${cols[iDate]}|${home}|${away}`), dateIso, home, away });
  }
  return out;
}

/**
 * Build a payload from football-data.co.uk. When `onlyLeagueIds` is provided,
 * only those (supported) leagues are built — used by dataService to fill the
 * Scotland/Turkey half-time gap that TheSportsDB leaves.
 */
export async function buildPayloadFromFootballDataCoUk(
  now: Date = new Date(),
  onlyLeagueIds?: number[],
  cachedPreviousLeagues?: Set<number>,
): Promise<ScanPayload> {
  const season = currentSeason(now);
  const startYear = seasonStartYear(now);
  const fromIso = now.toISOString();
  const toDate = new Date(now);
  toDate.setDate(toDate.getDate() + 7);
  const toIso = toDate.toISOString();

  const entries = Object.entries(DIV_CODES).filter(
    ([leagueIdStr]) => !onlyLeagueIds || onlyLeagueIds.includes(Number(leagueIdStr)),
  );

  // Shared fixtures file covers every division — fetch once.
  const fixturesCsvText = await fetchText(`${BASE}/fixtures.csv`);
  const fixturesCsv = fixturesCsvText ? parseCsv(fixturesCsvText) : null;

  const rows: TeamStatRow[] = [];
  const matches: NormalizedMatch[] = [];
  const upcomingMatches: NormalizedMatch[] = [];

  for (const [leagueIdStr, div] of entries) {
    const leagueId = Number(leagueIdStr);
    const league = leagueById(leagueId);
    if (!league) continue;

    // Current season only — the app's stats must never reach back into a
    // prior season, even early on when only 1-2 matches have been played.
    const currentText = await fetchText(`${BASE}/mmz4281/${seasonFolder(startYear)}/${div}.csv`);

    const currentPlayed = currentText ? parseSeasonResults(parseCsv(currentText), div) : [];
    if (currentPlayed.length === 0) continue;

    // Previous season is retained separately for previous-season statistics
    // and head-to-head history.
    const prevText = cachedPreviousLeagues?.has(leagueId)
      ? null
      : await fetchText(
          `${BASE}/mmz4281/${seasonFolder(startYear - 1)}/${div}.csv`,
        );
    const prevPlayed = prevText ? parseSeasonResults(parseCsv(prevText), div) : [];

    // Most-recent first.
    const allPlayed = [...currentPlayed].sort((a, b) => b.dateIso.localeCompare(a.dateIso));

    const upcoming = fixturesCsv ? parseFixtures(fixturesCsv, div) : [];
    const roundMap = await fetchTsdbRoundMap(leagueId, now);

    interface TeamAgg {
      name: string;
      played: { m: Played; home: boolean }[];
      previousPlayed: { m: Played; home: boolean }[];
      matchLog: H2HMatch[];
      next?: {
        fixtureId: number;
        date: string;
        opponent: string;
        home: boolean;
        round?: string | number;
      };
    }
    const teams = new Map<string, TeamAgg>();
    const ensure = (name: string): TeamAgg => {
      let t = teams.get(name);
      if (!t) {
        t = { name, played: [], previousPlayed: [], matchLog: [] };
        teams.set(name, t);
      }
      return t;
    };

    for (const m of allPlayed) {
      matches.push({
        key: `football-data-couk|${leagueId}|${season}|main|${m.id}`,
        source: 'football-data-couk',
        providerMatchId: String(m.id),
        leagueId,
        season,
        status: 'finished',
        date: m.dateIso,
        homeTeamId: synthId(`${div}|team|${m.home}`).toString(),
        awayTeamId: synthId(`${div}|team|${m.away}`).toString(),
        homeTeam: m.home,
        awayTeam: m.away,
        homeGoals: m.fthg,
        awayGoals: m.ftag,
        homeHalfTimeGoals: m.hthg,
        awayHalfTimeGoals: m.htag,
        updatedAt: now.toISOString(),
      });
      const home = ensure(m.home);
      const away = ensure(m.away);
      home.played.push({ m, home: true });
      away.played.push({ m, home: false });
      const entry: H2HMatch = {
        fixtureId: m.id,
        date: m.dateIso,
        season,
        homeTeam: m.home,
        awayTeam: m.away,
        homeGoals: m.fthg,
        awayGoals: m.ftag,
      };
      home.matchLog.push(entry);
      away.matchLog.push(entry);
    }

    for (const m of prevPlayed) {
      matches.push({
        key: `football-data-couk|${leagueId}|${season - 1}|main|${m.id}`,
        source: 'football-data-couk',
        providerMatchId: String(m.id),
        leagueId,
        season: season - 1,
        status: 'finished',
        date: m.dateIso,
        homeTeamId: synthId(`${div}|team|${m.home}`).toString(),
        awayTeamId: synthId(`${div}|team|${m.away}`).toString(),
        homeTeam: m.home,
        awayTeam: m.away,
        homeGoals: m.fthg,
        awayGoals: m.ftag,
        homeHalfTimeGoals: m.hthg,
        awayHalfTimeGoals: m.htag,
        updatedAt: now.toISOString(),
      });
      const home = teams.get(m.home);
      const away = teams.get(m.away);
      if (!home && !away) continue;
      const entry: H2HMatch = {
        fixtureId: m.id,
        date: m.dateIso,
        season: season - 1,
        homeTeam: m.home,
        awayTeam: m.away,
        homeGoals: m.fthg,
        awayGoals: m.ftag,
      };
      home?.matchLog.push(entry);
      away?.matchLog.push(entry);
      if (home) home.previousPlayed.push({ m, home: true });
      if (away) away.previousPlayed.push({ m, home: false });
    }

    for (const f of upcoming) {
      if (f.dateIso < fromIso || f.dateIso > toIso) continue;
      const round =
        roundMap.get(roundLookupKey(f.home, f.away, f.dateIso).find((key) => roundMap.has(key)) ?? '') ??
        undefined;
      const upcomingMatch: NormalizedMatch = {
        key: `football-data-couk|${leagueId}|${season}|main|${f.id}`,
        source: 'football-data-couk',
        providerMatchId: String(f.id),
        leagueId,
        season,
        status: 'scheduled',
        date: f.dateIso,
        homeTeamId: synthId(`${div}|team|${f.home}`).toString(),
        awayTeamId: synthId(`${div}|team|${f.away}`).toString(),
        homeTeam: f.home,
        awayTeam: f.away,
        round,
        updatedAt: now.toISOString(),
      };
      upcomingMatches.push(upcomingMatch);
      matches.push(upcomingMatch);
      const home = teams.get(f.home);
      const away = teams.get(f.away);
      if (home && !home.next)
        home.next = { fixtureId: f.id, date: f.dateIso, opponent: f.away, home: true, round };
      if (away && !away.next)
        away.next = { fixtureId: f.id, date: f.dateIso, opponent: f.home, home: false, round };
    }

    const oddsMap = await fetchLeagueOdds(leagueId);

    for (const t of teams.values()) {
      if (!t.next) continue;

      // Latest-5 overall W/D/L results (most recent first); t.played is
      // already current-season-only, ordered most-recent-first.
      const form = t.played.slice(0, 5).map(({ m, home }) =>
        outcomeFor(home ? m.fthg : m.ftag, home ? m.ftag : m.fthg),
      );

      // Both `season` and `lastN` are current-season matches only — the app's
      // "latest N" scan window must never reach back into a prior season,
      // even early on when only 1-2 matches have been played this season.
      const seasonHist = emptyHistory();
      for (const { m, home } of t.played) {
        const results = resultsFrom(m, home);
        for (const k of METRIC_KEYS) {
          seasonHist[k].push({
            fixtureId: m.id,
            date: m.dateIso,
            opponent: home ? m.away : m.home,
            hit: results[k],
            teamFirstHalfGoals: home ? m.hthg : m.htag,
            opponentFirstHalfGoals: home ? m.htag : m.hthg,
            teamSecondHalfGoals: home ? m.fthg - m.hthg : m.ftag - m.htag,
            opponentSecondHalfGoals: home ? m.ftag - m.htag : m.fthg - m.hthg,
          });
        }
      }

      const lastNHist = emptyHistory();
      for (const k of METRIC_KEYS) lastNHist[k] = seasonHist[k].slice(0, 10);

      const previousHist = emptyHistory();
      const previousPlayed = [...t.previousPlayed].sort((a, b) =>
        b.m.dateIso.localeCompare(a.m.dateIso),
      );
      for (const { m, home } of previousPlayed) {
        const results = resultsFrom(m, home);
        for (const k of METRIC_KEYS) {
          previousHist[k].push({
            fixtureId: m.id,
            date: m.dateIso,
            opponent: home ? m.away : m.home,
            hit: results[k],
            teamFirstHalfGoals: home ? m.hthg : m.htag,
            opponentFirstHalfGoals: home ? m.htag : m.hthg,
            teamSecondHalfGoals: home ? m.fthg - m.hthg : m.ftag - m.htag,
            opponentSecondHalfGoals: home ? m.ftag - m.htag : m.fthg - m.hthg,
          });
        }
      }

      const implied = impliedForTeam(oddsMap, t.next, t.name);

      const matchLog = [...t.matchLog].sort((a, b) => b.date.localeCompare(a.date));

      rows.push({
        teamId: synthId(`${div}|team|${t.name}`),
        teamName: t.name,
        leagueId,
        leagueName: league.name,
        seasonMatchesPlayed: t.played.length,
        form,
        lastN: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(lastNHist[k], implied[k]) }),
          {} as TeamStatRow['lastN'],
        ),
        season: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(seasonHist[k], implied[k]) }),
          {} as TeamStatRow['season'],
        ),
        previousSeason: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(previousHist[k], implied[k]) }),
          {} as NonNullable<TeamStatRow['previousSeason']>,
        ),
        previousSeasonMatchesPlayed: previousPlayed.length,
        matchLog,
        nextFixture: t.next,
      });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    source: 'football-data-couk',
    season,
    rows,
    matches,
    upcomingMatches,
  };
}
