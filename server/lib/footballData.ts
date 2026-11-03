// football-data.org integration — OPTIONAL fixtures fallback for major EU
// leagues, used only when API_FOOTBALL_KEY is not set but FOOTBALL_DATA_KEY is.
// Free tier covers a limited set of competitions. Requires FOOTBALL_DATA_KEY.

import {
  canUseLeagueRanking,
  currentSeason,
  leagueById,
  leagueNameForPhase,
  leaguePhaseForRound,
  matchBelongsToLeaguePhase,
} from '../../shared/leagues.js';
import { aggregateMetric, outcomeFor } from '../../shared/stats.js';
import {
  H2HMatch,
  CompetitionPhase,
  MatchResult,
  MetricKey,
  METRIC_KEYS,
  NormalizedMatch,
  ScanPayload,
  TeamStatRow,
} from '../../shared/types.js';
import { fetchLeagueOdds } from './oddsApi.js';
import { ProviderRateLimitError } from './rateLimit.js';
import { impliedForTeam } from './apiFootball.js';
import { fetchWithRateLimit } from './rateLimit.js';

const BASE = 'https://api.football-data.org/v4';

// API-Football league id → football-data.org competition code (free-tier subset).
const COMP_CODES: Record<number, string> = {
  39: 'PL', // Premier League
  40: 'ELC', // EFL Championship
  140: 'PD', // La Liga
  78: 'BL1', // Bundesliga
  135: 'SA', // Serie A
  61: 'FL1', // Ligue 1
  88: 'DED', // Eredivisie
  94: 'PPL', // Primeira Liga (Portugal — free tier)
  71: 'BSA', // Brazilian Série A (free tier)
  2: 'CL', // Champions League
};

export const FOOTBALL_DATA_SUPPORTED_LEAGUE_IDS = Object.keys(COMP_CODES).map(
  Number,
);

interface FdMatch {
  id: number;
  utcDate: string;
  status: string; // FINISHED | TIMED | SCHEDULED | ...
  stage?: string | null;
  matchday?: number | null;
  homeTeam: { id: number; name: string };
  awayTeam: { id: number; name: string };
  score: {
    fullTime: { home: number | null; away: number | null };
    halfTime: { home: number | null; away: number | null };
  };
}

interface FdStandingRow {
  position?: number | string | null;
  team?: { id?: number | null };
}

interface FdStandingsGroup {
  table?: FdStandingRow[];
}

function errorMessage(body: string): string {
  if (!body) return '';

  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object') {
      const message = (parsed as { message?: unknown }).message;
      if (typeof message === 'string' && message) return `: ${message}`;
    }
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }

  return '';
}

async function throwProviderError(
  res: Response,
  label: string,
): Promise<never> {
  const body = await res.text();
  throw new Error(`${label} → ${res.status}${errorMessage(body)}`);
}

function resultsFrom(m: FdMatch, teamIsHome: boolean): Record<MetricKey, boolean | null> {
  const gh = m.score.fullTime.home ?? 0;
  const ga = m.score.fullTime.away ?? 0;
  const hh = m.score.halfTime.home ?? 0;
  const ha = m.score.halfTime.away ?? 0;
  const teamHT = teamIsHome ? hh : ha;
  const oppHT = teamIsHome ? ha : hh;
  const teamFT = teamIsHome ? gh : ga;
  const oppFT = teamIsHome ? ga : gh;
  const total = gh + ga;
  const bothScored = gh >= 1 && ga >= 1;
  const htAvailable = m.score.halfTime.home !== null && m.score.halfTime.away !== null;
  const team2H = htAvailable ? teamFT - teamHT : null;
  const opp2H = htAvailable ? oppFT - oppHT : null;
  return {
    score1H: teamHT >= 1,
    noScore1H: teamHT === 0,
    cleanSheet1H: oppHT === 0,
    noCleanSheet1H: oppHT >= 1,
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

async function fetchMatches(
  code: string,
  season: number,
  useCurrentEndpoint = false,
): Promise<FdMatch[]> {
  const key = process.env.FOOTBALL_DATA_KEY?.trim() ?? '';
  // The unfiltered endpoint is the provider's current-season endpoint. The
  // season filter is intended for former seasons and can reject a newly
  // starting season before it appears in the season catalogue.
  const urls = useCurrentEndpoint
    ? [
        `${BASE}/competitions/${code}/matches`,
        `${BASE}/competitions/${code}/matches?season=${season}`,
      ]
    : [`${BASE}/competitions/${code}/matches?season=${season}`];

  for (const url of urls) {
    // Free tier allows ~10 requests/minute. Retry on 429 with backoff.
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetchWithRateLimit(url, { headers: { 'X-Auth-Token': key } });
      if (res.status === 429) {
        // Throw so callers do not mistake a rate-limited empty response for
        // "the league has no data" (which wiped cached rows and blocked the
        // TheSportsDB fallback).
        console.warn(`[football-data] ${code} rate-limited; skipping this league`);
        throw new ProviderRateLimitError('football-data', res.status);
      }
      if (res.status === 404) {
        // Season/competition not available on this plan → try the next URL.
        console.warn(
          `[football-data] ${code} → 404 (${
            url.includes('season')
              ? 'season unavailable'
              : 'current season unavailable'
          })`,
        );
        break;
      }
      if (!res.ok) {
        await throwProviderError(res, `football-data ${code}`);
      }
      const json = (await res.json()) as { matches?: FdMatch[] };
      return json.matches ?? [];
    }
  }
  // Nothing available for this competition — skip it gracefully.
  return [];
}

async function fetchStandings(
  code: string,
): Promise<Map<number, number>> {
  const key = process.env.FOOTBALL_DATA_KEY?.trim() ?? '';
  const urls = [`${BASE}/competitions/${code}/standings`];

  for (const url of urls) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetchWithRateLimit(url, { headers: { 'X-Auth-Token': key } });
      if (res.status === 429) {
        console.warn(`[football-data] ${code} standings rate-limited; skipping standings`);
        return new Map();
      }
      if (res.status === 404) {
        console.warn(
          `[football-data] ${code} standings → 404 (current standings unavailable)`,
        );
        break;
      }
      if (!res.ok) {
        await throwProviderError(res, `football-data ${code} standings`);
      }

      const json = (await res.json()) as { standings?: FdStandingsGroup[] };
      const ranks = new Map<number, number>();
      for (const group of json.standings ?? []) {
        for (const row of group.table ?? []) {
          const teamId = Number(row.team?.id);
          const position = Number(row.position);
          if (
            Number.isInteger(teamId) &&
            Number.isInteger(position) &&
            position > 0
          ) {
            ranks.set(teamId, position);
          }
        }
      }
      return ranks;
    }
  }

  return new Map();
}

function emptyHistory(): Record<MetricKey, MatchResult[]> {
  return METRIC_KEYS.reduce(
    (acc, k) => ({ ...acc, [k]: [] as MatchResult[] }),
    {} as Record<MetricKey, MatchResult[]>,
  );
}

export async function buildPayloadFromFootballData(
  now: Date = new Date(),
  onlyLeagueIds?: number[],
  cachedPreviousLeagues?: Set<number>,
): Promise<ScanPayload> {
  const season = currentSeason(now);
  const fromIso = now.toISOString();
  const toDate = new Date(now);
  toDate.setDate(toDate.getDate() + 7);
  const toIso = toDate.toISOString();

  const rows: TeamStatRow[] = [];
  const allMatches: NormalizedMatch[] = [];
  const upcomingMatches: NormalizedMatch[] = [];
  const fetchedLeagueIds: number[] = [];
  const incompleteLeagueIds: number[] = [];

  let first = true;
  const entries = Object.entries(COMP_CODES).filter(
    ([leagueIdStr]) =>
      !onlyLeagueIds || onlyLeagueIds.includes(Number(leagueIdStr)),
  );

  for (const [leagueIdStr, code] of entries) {
    // Space out requests to respect the free tier (~10 req/min).
    if (!first) await new Promise((r) => setTimeout(r, 7000));
    first = false;
    const leagueId = Number(leagueIdStr);
    const league = leagueById(leagueId);
    if (!league) continue;

    let matches: FdMatch[] = [];
    try {
      matches = await fetchMatches(code, season, true);
    } catch (err) {
      if (err instanceof ProviderRateLimitError) {
        incompleteLeagueIds.push(leagueId);
      }
      const message = err instanceof Error ? err.message : String(err);
      console.error(
        `[football-data] league ${league.name} (${leagueId}, competition ${code}) ` +
          `current-season fetch failed: ${message}`,
      );
      continue;
    }
    // The league is marked fetched only after it produces rows (see below).
    const rowsBeforeLeague = rows.length;

    // Previous season's matches are retained separately for previous-season
    // statistics and head-to-head history.
    let prevMatches: FdMatch[] = [];
    if (!cachedPreviousLeagues?.has(leagueId)) {
      await new Promise((r) => setTimeout(r, 7000));
      try {
        prevMatches = await fetchMatches(code, season - 1);
      } catch (err) {
        if (err instanceof ProviderRateLimitError) {
          incompleteLeagueIds.push(leagueId);
        }
        const message = err instanceof Error ? err.message : String(err);
        console.warn(
          `[football-data] league ${league.name} (${leagueId}, competition ${code}) ` +
            `previous-season fetch failed: ${message}`,
        );
      }
    }

    const oddsMap = await fetchLeagueOdds(leagueId);

    interface TeamAgg {
      id: number;
      name: string;
      played: { m: FdMatch; home: boolean; phase: CompetitionPhase }[];
      previousPlayed: { m: FdMatch; home: boolean; phase: CompetitionPhase }[];
      matchLog: H2HMatch[];
      next?: {
        fixtureId: number;
        date: string;
        opponent: string;
        opponentId: number;
        home: boolean;
        phase: CompetitionPhase;
        round?: string | number;
        stage?: string | null;
      };
    }
    const teams = new Map<number, TeamAgg>();
    const ensure = (id: number, name: string): TeamAgg => {
      let t = teams.get(id);
      if (!t) {
        t = { id, name, played: [], previousPlayed: [], matchLog: [] };
        teams.set(id, t);
      }
      return t;
    };

    for (const m of matches) {
      const home = ensure(m.homeTeam.id, m.homeTeam.name);
      const away = ensure(m.awayTeam.id, m.awayTeam.name);
      const phase = leaguePhaseForRound(leagueId, m.stage);
      if (m.status === 'FINISHED') {
        allMatches.push({
          key: `football-data|${leagueId}|${season}|${phase}|${m.id}`,
          source: 'football-data',
          providerMatchId: String(m.id),
          leagueId,
          season,
          phase,
          status: 'finished',
          date: m.utcDate,
          homeTeamId: String(m.homeTeam.id),
          awayTeamId: String(m.awayTeam.id),
          homeTeam: m.homeTeam.name,
          awayTeam: m.awayTeam.name,
          homeGoals: m.score.fullTime.home,
          awayGoals: m.score.fullTime.away,
          homeHalfTimeGoals: m.score.halfTime.home,
          awayHalfTimeGoals: m.score.halfTime.away,
          round: m.matchday ?? m.stage ?? undefined,
          updatedAt: now.toISOString(),
        });
        home.played.push({ m, home: true, phase });
        away.played.push({ m, home: false, phase });
        const entry: H2HMatch = {
          fixtureId: m.id,
          date: m.utcDate,
          season,
          phase,
          homeTeam: m.homeTeam.name,
          awayTeam: m.awayTeam.name,
          homeGoals: m.score.fullTime.home ?? 0,
          awayGoals: m.score.fullTime.away ?? 0,
        };
        home.matchLog.push(entry);
        away.matchLog.push(entry);
      } else if (m.utcDate >= fromIso && m.utcDate <= toIso) {
        allMatches.push({
          key: `football-data|${leagueId}|${season}|${phase}|${m.id}`,
          source: 'football-data',
          providerMatchId: String(m.id),
          leagueId,
          season,
          phase,
          status: 'scheduled',
          date: m.utcDate,
          homeTeamId: String(m.homeTeam.id),
          awayTeamId: String(m.awayTeam.id),
          homeTeam: m.homeTeam.name,
          awayTeam: m.awayTeam.name,
          round: m.matchday ?? m.stage ?? undefined,
          updatedAt: now.toISOString(),
        });
        upcomingMatches.push({
          key: `football-data|${leagueId}|${season}|${phase}|${m.id}`,
          source: 'football-data',
          providerMatchId: String(m.id),
          leagueId,
          season,
          phase,
          status: 'scheduled',
          date: m.utcDate,
          homeTeamId: String(m.homeTeam.id),
          awayTeamId: String(m.awayTeam.id),
          homeTeam: m.homeTeam.name,
          awayTeam: m.awayTeam.name,
          round: m.matchday ?? m.stage ?? undefined,
          updatedAt: now.toISOString(),
        });
        const homeNext = {
          fixtureId: m.id,
          date: m.utcDate,
          opponent: m.awayTeam.name,
          opponentId: m.awayTeam.id,
          home: true,
          phase,
          round: m.matchday ?? m.stage ?? undefined,
          stage: m.stage,
        };
        const awayNext = {
          fixtureId: m.id,
          date: m.utcDate,
          opponent: m.homeTeam.name,
          opponentId: m.homeTeam.id,
          home: false,
          phase,
          round: m.matchday ?? m.stage ?? undefined,
          stage: m.stage,
        };
        if (!home.next || m.utcDate < home.next.date) home.next = homeNext;
        if (!away.next || m.utcDate < away.next.date) away.next = awayNext;
      }
    }

    const rankingNeeded = [...teams.values()].some(
      (team) =>
        team.next &&
        canUseLeagueRanking(
          leagueId,
          team.next.stage ?? team.next.round,
          team.next.phase,
        ),
    );
    let standings = new Map<number, number>();
    if (rankingNeeded) {
      try {
        standings = await fetchStandings(code);
      } catch (err) {
        console.warn(`[football-data] ${code} standings unavailable`, err);
      }
    }

    for (const m of prevMatches) {
      if (m.status !== 'FINISHED') continue;
      const phase = leaguePhaseForRound(leagueId, m.stage);
      allMatches.push({
        key: `football-data|${leagueId}|${season - 1}|${phase}|${m.id}`,
        source: 'football-data',
        providerMatchId: String(m.id),
        leagueId,
        season: season - 1,
        phase,
        status: 'finished',
        date: m.utcDate,
        homeTeamId: String(m.homeTeam.id),
        awayTeamId: String(m.awayTeam.id),
        homeTeam: m.homeTeam.name,
        awayTeam: m.awayTeam.name,
        homeGoals: m.score.fullTime.home,
        awayGoals: m.score.fullTime.away,
        homeHalfTimeGoals: m.score.halfTime.home,
        awayHalfTimeGoals: m.score.halfTime.away,
        round: m.matchday ?? m.stage ?? undefined,
        updatedAt: now.toISOString(),
      });
      const home = teams.get(m.homeTeam.id);
      const away = teams.get(m.awayTeam.id);
      if (!home && !away) continue;
      const entry: H2HMatch = {
        fixtureId: m.id,
        date: m.utcDate,
        season: season - 1,
        phase: leaguePhaseForRound(leagueId, m.stage),
        homeTeam: m.homeTeam.name,
        awayTeam: m.awayTeam.name,
        homeGoals: m.score.fullTime.home ?? 0,
        awayGoals: m.score.fullTime.away ?? 0,
      };
      home?.matchLog.push(entry);
      away?.matchLog.push(entry);
      if (home) home.previousPlayed.push({ m, home: true, phase: entry.phase ?? 'main' });
      if (away) away.previousPlayed.push({ m, home: false, phase: entry.phase ?? 'main' });
    }

    for (const t of teams.values()) {
      if (!t.next) continue;
      const phase = t.next.phase ?? 'main';
      const played = [...t.played]
        .filter((match) => match.phase === phase)
        .sort((a, b) => b.m.utcDate.localeCompare(a.m.utcDate));

      // Latest-5 overall W/D/L results (most recent first).
      const form = played.slice(0, 5).map(({ m, home }) => {
        const gh = m.score.fullTime.home ?? 0;
        const ga = m.score.fullTime.away ?? 0;
        return outcomeFor(home ? gh : ga, home ? ga : gh);
      });

      const seasonHist = emptyHistory();
      for (const { m, home } of played) {
        const results = resultsFrom(m, home);
        for (const k of METRIC_KEYS) {
          seasonHist[k].push({
            fixtureId: m.id,
            date: m.utcDate,
            opponent: home ? m.awayTeam.name : m.homeTeam.name,
            hit: results[k],
            teamFirstHalfGoals: home ? m.score.halfTime.home : m.score.halfTime.away,
            opponentFirstHalfGoals: home ? m.score.halfTime.away : m.score.halfTime.home,
            teamSecondHalfGoals:
              m.score.halfTime.home !== null && m.score.halfTime.away !== null
                ? (home ? m.score.fullTime.home : m.score.fullTime.away)! -
                  (home ? m.score.halfTime.home : m.score.halfTime.away)!
                : null,
            opponentSecondHalfGoals:
              m.score.halfTime.home !== null && m.score.halfTime.away !== null
                ? (home ? m.score.fullTime.away : m.score.fullTime.home)! -
                  (home ? m.score.halfTime.away : m.score.halfTime.home)!
                : null,
          });
        }
      }

      const lastNHist = emptyHistory();
      for (const k of METRIC_KEYS) lastNHist[k] = seasonHist[k].slice(0, 10);

      const previousPhasePlayed = t.previousPlayed
        .filter((match) => match.phase === phase)
        .sort((a, b) => b.m.utcDate.localeCompare(a.m.utcDate));
      const previousHist = emptyHistory();
      for (const { m, home } of previousPhasePlayed) {
        const results = resultsFrom(m, home);
        for (const k of METRIC_KEYS) {
          previousHist[k].push({
            fixtureId: m.id,
            date: m.utcDate,
            opponent: home ? m.awayTeam.name : m.homeTeam.name,
            hit: results[k],
            teamFirstHalfGoals: home ? m.score.halfTime.home : m.score.halfTime.away,
            opponentFirstHalfGoals: home ? m.score.halfTime.away : m.score.halfTime.home,
            teamSecondHalfGoals:
              m.score.halfTime.home !== null && m.score.halfTime.away !== null
                ? (home ? m.score.fullTime.home : m.score.fullTime.away)! -
                  (home ? m.score.halfTime.home : m.score.halfTime.away)!
                : null,
            opponentSecondHalfGoals:
              m.score.halfTime.home !== null && m.score.halfTime.away !== null
                ? (home ? m.score.fullTime.away : m.score.fullTime.home)! -
                  (home ? m.score.halfTime.away : m.score.halfTime.home)!
                : null,
          });
        }
      }

      const implied = impliedForTeam(oddsMap, t.next, t.name);

      const matchLog = [...t.matchLog]
        .filter((match) => matchBelongsToLeaguePhase(leagueId, phase, match.phase))
        .sort((a, b) => b.date.localeCompare(a.date));

      const rankingAllowed = canUseLeagueRanking(
        leagueId,
        t.next.stage ?? t.next.round,
        phase,
      );
      const teamRank = rankingAllowed ? standings.get(t.id) : undefined;
      const opponentRank = rankingAllowed
        ? standings.get(t.next.opponentId)
        : undefined;

      rows.push({
        teamId: t.id,
        teamName: t.name,
        leagueId,
        leagueName: leagueNameForPhase(leagueId, phase),
        teamRank,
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
        previousSeason: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(previousHist[k], implied[k]) }),
          {} as NonNullable<TeamStatRow['previousSeason']>,
        ),
        previousSeasonMatchesPlayed: previousPhasePlayed.length,
        matchLog,
        nextFixture: {
          fixtureId: t.next.fixtureId,
          date: t.next.date,
          opponent: t.next.opponent,
          opponentRank,
          home: t.next.home,
          phase: t.next.phase,
          round: t.next.round,
        },
      });
    }

    // Only claim the league as covered when it produced usable rows. An
    // empty result (no fixture in the 7-day window, empty provider response)
    // must leave the league uncovered so TheSportsDB can fill it and the
    // cache merge does not wipe the previously cached rows.
    if (rows.length > rowsBeforeLeague) {
      fetchedLeagueIds.push(leagueId);
    } else {
      console.warn(
        `[football-data] league ${league.name} (${leagueId}) produced no upcoming rows; leaving it for fallback providers`,
      );
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    source: 'football-data',
    season,
    rows,
    matches: allMatches,
    upcomingMatches,
    fetchedLeagueIds,
    incompleteLeagueIds: [...new Set(incompleteLeagueIds)],
  };
}
