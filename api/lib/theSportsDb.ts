// TheSportsDB integration — free backup source used to fill leagues that the
// main route (football-data.org) does not cover. Requires THESPORTSDB_KEY
// (defaults to the public test key "123"). Provides fixtures + full-time and
// (where available) half-time scores — enough for all 6 scan metrics.
// Docs: https://www.thesportsdb.com/api.php

import { currentSeason, leagueById } from '../../shared/leagues';
import { aggregateMetric } from '../../shared/stats';
import {
  MatchResult,
  MetricKey,
  METRIC_KEYS,
  ScanPayload,
  TeamStatRow,
} from '../../shared/types';
import { fetchLeagueOdds } from './oddsApi';
import { impliedForTeam } from './apiFootball';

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
  292: '4689', // South Korean K League 1
  188: '4356', // Australian A-League
  296: '4743', // Thai League 1 (Thai Premier League)
  307: '4668', // Saudi Pro League
  203: '4339', // Turkish Süper Lig
  2: '4480', // UEFA Champions League
  3: '4481', // UEFA Europa League
  848: '5071', // UEFA Europa Conference League
  // AFC Champions League: no reliable TheSportsDB id (stays mock) — omitted.
};

export const TSDB_SUPPORTED_LEAGUE_IDS = Object.keys(TSDB_LEAGUE_IDS).map(Number);

interface TsdbEvent {
  idEvent: string;
  dateEvent: string; // YYYY-MM-DD
  strTimestamp?: string | null; // ISO with time (may be null)
  strStatus?: string | null; // "Match Finished" | "Not Started" | ...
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

/**
 * Gather as many events as possible for a league. The free "123" key caps
 * eventsseason at ~15 and next/past at ~15, so we merge all three (dedup by
 * idEvent). A Patreon key returns the full season from eventsseason alone.
 */
async function fetchSeasonEvents(tsdbLeagueId: string, season: number): Promise<TsdbEvent[]> {
  const byId = new Map<string, TsdbEvent>();

  const add = (events: TsdbEvent[] | null | undefined) => {
    for (const e of events ?? []) if (e?.idEvent) byId.set(e.idEvent, e);
  };

  const getEvents = async (url: string) => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const json = (await res.json()) as { events?: TsdbEvent[] | null };
      return json.events ?? null;
    } catch (err) {
      console.warn(`[thesportsdb] fetch failed ${url}`, err);
      return null;
    }
  };

  // Full-season history (best on a paid key; capped on free).
  for (const s of tsdbSeasons(season)) {
    const events = await getEvents(`${base()}/eventsseason.php?id=${tsdbLeagueId}&s=${s}`);
    if (events && events.length) {
      add(events);
      break; // first season format that returns data wins
    }
  }

  // Recent results + upcoming fixtures (free-tier friendly, fills gaps).
  add(await getEvents(`${base()}/eventspastleague.php?id=${tsdbLeagueId}`));
  add(await getEvents(`${base()}/eventsnextleague.php?id=${tsdbLeagueId}`));

  return [...byId.values()];
}

function isFinished(ev: TsdbEvent): boolean {
  if (ev.intHomeScore === null || ev.intAwayScore === null) return false;
  const status = (ev.strStatus || '').toLowerCase();
  if (status.includes('finished') || status === 'ft' || status === 'match finished') return true;
  // Some feeds leave status blank but populate scores for played games.
  return status === '' || status === 'null';
}

function eventIso(ev: TsdbEvent): string {
  if (ev.strTimestamp) return new Date(ev.strTimestamp).toISOString();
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
  const total = gh + ga;
  const bothScored = gh >= 1 && ga >= 1;

  return {
    // 1st-half metrics need HT scores; null (no data) when unavailable.
    score1H: htAvailable ? teamHT >= 1 : null,
    noCleanSheet1H: htAvailable ? oppHT >= 1 : null,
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
    // Space out requests to respect the free test key rate limit.
    if (!first) await new Promise((r) => setTimeout(r, 1500));
    first = false;

    const leagueId = Number(leagueIdStr);
    const league = leagueById(leagueId);
    if (!league) continue;

    const events = await fetchSeasonEvents(tsdbId, season);
    if (events.length === 0) continue;

    interface TeamAgg {
      id: string;
      name: string;
      played: { ev: TsdbEvent; home: boolean }[];
      next?: { fixtureId: number; date: string; opponent: string; home: boolean };
    }
    const teams = new Map<string, TeamAgg>();
    const ensure = (id: string, name: string): TeamAgg => {
      let t = teams.get(id);
      if (!t) {
        t = { id, name, played: [] };
        teams.set(id, t);
      }
      return t;
    };

    for (const ev of events) {
      const home = ensure(ev.idHomeTeam, ev.strHomeTeam);
      const away = ensure(ev.idAwayTeam, ev.strAwayTeam);
      const iso = eventIso(ev);
      if (isFinished(ev)) {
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

      rows.push({
        teamId: Number(t.id),
        teamName: t.name,
        leagueId,
        leagueName: league.name,
        seasonMatchesPlayed: played.length,
        lastN: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(lastNHist[k], implied[k]) }),
          {} as TeamStatRow['lastN'],
        ),
        season: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(seasonHist[k], implied[k]) }),
          {} as TeamStatRow['season'],
        ),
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

