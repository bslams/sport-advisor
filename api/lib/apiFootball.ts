import {
  canUseLeagueRanking,
  LEAGUES,
  currentSeason,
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
import { fetchLeagueOdds, normalizeTeam, FixtureOdds } from './oddsApi.js';
import { fetchWithRateLimit, ProviderRateLimitError } from './rateLimit.js';

/** Market-implied % per metric for a team's upcoming fixture (null if none). */
export function impliedForTeam(
  oddsMap: Map<string, FixtureOdds> | null,
  next: { opponent: string; home: boolean },
  teamName: string,
): Record<MetricKey, number | null> {
  const base = METRIC_KEYS.reduce(
    (acc, k) => ({ ...acc, [k]: null as number | null }),
    {} as Record<MetricKey, number | null>,
  );
  if (!oddsMap) return base;

  const home = next.home ? teamName : next.opponent;
  const away = next.home ? next.opponent : teamName;
  const odds = oddsMap.get(`${normalizeTeam(home)}|${normalizeTeam(away)}`);
  if (!odds) return base;

  base.over25 = odds.over25;
  base.under25 = odds.under25;
  return base;
}

const BASE = 'https://v3.football.api-sports.io';

interface ApiFixture {
  fixture: { id: number; date: string; status: { short: string } };
  league?: { round?: string | null };
  teams: { home: { id: number; name: string }; away: { id: number; name: string } };
  goals: { home: number | null; away: number | null };
  score: { halftime: { home: number | null; away: number | null } };
}

interface ApiStanding {
  rank?: number | string | null;
  team?: { id?: number | null };
}

const FINISHED = new Set(['FT', 'AET', 'PEN']);

/** Thrown when the API-Football plan cannot access the requested season. */
export class PlanRestrictedError extends Error {}

async function apiGet(path: string): Promise<any> {
  const key = process.env.API_FOOTBALL_KEY;
  if (!key) throw new Error('API_FOOTBALL_KEY not set');
  const res = await fetchWithRateLimit(`${BASE}${path}`, {
    headers: { 'x-apisports-key': key },
  });
  if (res.status === 429 || res.status === 403) {
    throw new ProviderRateLimitError('api-football', res.status);
  }
  if (!res.ok) throw new Error(`API-Football ${path} → ${res.status}`);
  const json = (await res.json()) as { response?: unknown; errors?: Record<string, string> };
  if (json.errors && Object.keys(json.errors).length) {
    const msg = JSON.stringify(json.errors);
    if (json.errors.plan) throw new PlanRestrictedError(json.errors.plan);
    console.warn('[api-football] errors', msg);
  }
  return json.response ?? [];
}

async function fetchLeagueStandings(
  leagueId: number,
  season: number,
): Promise<Map<number, number>> {
  try {
    const response = await apiGet(`/standings?league=${leagueId}&season=${season}`);
    const ranks = new Map<number, number>();
    if (!Array.isArray(response)) return ranks;

    for (const item of response as Array<{
      league?: { standings?: unknown };
    }>) {
      const groups = item.league?.standings;
      if (!Array.isArray(groups)) continue;
      for (const group of groups) {
        if (!Array.isArray(group)) continue;
        for (const standing of group as ApiStanding[]) {
          const teamId = Number(standing.team?.id);
          const rank = Number(standing.rank);
          if (
            Number.isInteger(teamId) &&
            Number.isInteger(rank) &&
            rank > 0
          ) {
            ranks.set(teamId, rank);
          }
        }
      }
    }
    return ranks;
  } catch (err) {
    console.warn(`[api-football] league ${leagueId} standings unavailable`, err);
    return new Map();
  }
}

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Per-team metric hit for a single fixture (from that team's perspective). */
function fixtureToResults(
  fx: ApiFixture,
  teamIsHome: boolean,
): Record<MetricKey, boolean | null> {
  const gh = fx.goals.home ?? 0;
  const ga = fx.goals.away ?? 0;
  const hh = fx.score.halftime.home ?? 0;
  const ha = fx.score.halftime.away ?? 0;
  const teamHT = teamIsHome ? hh : ha;
  const oppHT = teamIsHome ? ha : hh;
  const teamFT = teamIsHome ? gh : ga;
  const oppFT = teamIsHome ? ga : gh;
  const total = gh + ga;
  const bothScored = gh >= 1 && ga >= 1;

  // 2nd-half goals = FT - HT (available only when HT data is present)
  const htAvailable = fx.score.halftime.home !== null && fx.score.halftime.away !== null;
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

function emptyHistory(): Record<MetricKey, MatchResult[]> {
  return METRIC_KEYS.reduce(
    (acc, k) => ({ ...acc, [k]: [] as MatchResult[] }),
    {} as Record<MetricKey, MatchResult[]>,
  );
}

/** Fetch the full current-season dataset for all configured leagues. */
export async function buildPayloadFromApi(
  now: Date = new Date(),
  cachedPreviousLeagues?: Set<number>,
  targetLeagueIds?: readonly number[],
): Promise<ScanPayload> {
  const season = currentSeason(now);
  const from = ymd(now);
  const toDate = new Date(now);
  toDate.setDate(toDate.getDate() + 7);
  const to = ymd(toDate);

  const rows: TeamStatRow[] = [];
  const matches: NormalizedMatch[] = [];
  const upcomingMatches: NormalizedMatch[] = [];
  const fetchedLeagueIds: number[] = [];
  const incompleteLeagueIds: number[] = [];

  for (const league of LEAGUES) {
    if (targetLeagueIds && !targetLeagueIds.includes(league.id)) continue;
    // 1 request: all season fixtures (finished + scheduled) for this league.
    let fixtures: ApiFixture[] = [];
    try {
      fixtures = await apiGet(`/fixtures?league=${league.id}&season=${season}`);
    } catch (err) {
      if (err instanceof PlanRestrictedError) throw err; // let fallback take over
      console.error(`[api-football] league ${league.id} fixtures failed`, err);
      continue;
    }
    // The current-season provider request completed without a rate limit.
    // A league can therefore be complete even when it has no usable fixtures
    // for the current scan window.
    fetchedLeagueIds.push(league.id);

    // Previous season's finished fixtures are retained separately for
    // previous-season statistics and head-to-head history.
    let prevFixtures: ApiFixture[] = [];
    if (!cachedPreviousLeagues?.has(league.id)) {
      try {
        prevFixtures = await apiGet(`/fixtures?league=${league.id}&season=${season - 1}`);
      } catch (err) {
        if (err instanceof ProviderRateLimitError) {
          incompleteLeagueIds.push(league.id);
        }
        console.warn(`[api-football] league ${league.id} previous-season fixtures failed`, err);
      }
    }

    // Optional: market-implied odds for this league (The Odds API).
    const oddsMap = await fetchLeagueOdds(league.id);

    // Group played matches per team, and find each team's next fixture in 7 days.
    interface TeamAgg {
      id: number;
      name: string;
      played: { fx: ApiFixture; home: boolean; phase: CompetitionPhase }[];
      previousPlayed: { fx: ApiFixture; home: boolean; phase: CompetitionPhase }[];
      matchLog: H2HMatch[];
      next?: {
        fixtureId: number;
        date: string;
        opponent: string;
        opponentId: number;
        home: boolean;
        phase: CompetitionPhase;
        round?: string | number;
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

    for (const fx of fixtures) {
      const home = ensure(fx.teams.home.id, fx.teams.home.name);
      const away = ensure(fx.teams.away.id, fx.teams.away.name);
      const status = fx.fixture.status.short;
      const date = fx.fixture.date;
      const phase = leaguePhaseForRound(league.id, fx.league?.round);

      if (FINISHED.has(status)) {
        matches.push({
          key: `api-football|${league.id}|${season}|${phase}|${fx.fixture.id}`,
          source: 'api-football',
          providerMatchId: String(fx.fixture.id),
          leagueId: league.id,
          season,
          phase,
          status: 'finished',
          date,
          homeTeamId: String(fx.teams.home.id),
          awayTeamId: String(fx.teams.away.id),
          homeTeam: fx.teams.home.name,
          awayTeam: fx.teams.away.name,
          homeGoals: fx.goals.home,
          awayGoals: fx.goals.away,
          homeHalfTimeGoals: fx.score.halftime.home,
          awayHalfTimeGoals: fx.score.halftime.away,
          round: fx.league?.round ?? undefined,
          updatedAt: now.toISOString(),
        });
        home.played.push({ fx, home: true, phase });
        away.played.push({ fx, home: false, phase });
        const entry: H2HMatch = {
          fixtureId: fx.fixture.id,
          date,
          season,
          phase,
          homeTeam: fx.teams.home.name,
          awayTeam: fx.teams.away.name,
          homeGoals: fx.goals.home ?? 0,
          awayGoals: fx.goals.away ?? 0,
        };
        home.matchLog.push(entry);
        away.matchLog.push(entry);
      } else if (date >= `${from}` && date <= `${to}T23:59:59Z`) {
        matches.push({
          key: `api-football|${league.id}|${season}|${phase}|${fx.fixture.id}`,
          source: 'api-football',
          providerMatchId: String(fx.fixture.id),
          leagueId: league.id,
          season,
          phase,
          status: 'scheduled',
          date,
          homeTeamId: String(fx.teams.home.id),
          awayTeamId: String(fx.teams.away.id),
          homeTeam: fx.teams.home.name,
          awayTeam: fx.teams.away.name,
          round: fx.league?.round ?? undefined,
          updatedAt: now.toISOString(),
        });
        upcomingMatches.push({
          key: `api-football|${league.id}|${season}|${phase}|${fx.fixture.id}`,
          source: 'api-football',
          providerMatchId: String(fx.fixture.id),
          leagueId: league.id,
          season,
          phase,
          status: 'scheduled',
          date,
          homeTeamId: String(fx.teams.home.id),
          awayTeamId: String(fx.teams.away.id),
          homeTeam: fx.teams.home.name,
          awayTeam: fx.teams.away.name,
          round: fx.league?.round ?? undefined,
          updatedAt: now.toISOString(),
        });
        const homeNext = {
          fixtureId: fx.fixture.id,
          date,
          opponent: fx.teams.away.name,
          opponentId: fx.teams.away.id,
          home: true,
          phase,
          round: fx.league?.round ?? undefined,
        };
        const awayNext = {
          fixtureId: fx.fixture.id,
          date,
          opponent: fx.teams.home.name,
          opponentId: fx.teams.home.id,
          home: false,
          phase,
          round: fx.league?.round ?? undefined,
        };
        if (!home.next || date < home.next.date) home.next = homeNext;
        if (!away.next || date < away.next.date) away.next = awayNext;
      }
    }

    // Fold in previous-season finished fixtures for matchLog ONLY (keeps
    // lastN/season metric stats strictly current-season, per earlier fix).
    for (const fx of prevFixtures) {
      if (!FINISHED.has(fx.fixture.status.short)) continue;
      const phase = leaguePhaseForRound(league.id, fx.league?.round);
      matches.push({
        key: `api-football|${league.id}|${season - 1}|${phase}|${fx.fixture.id}`,
        source: 'api-football',
        providerMatchId: String(fx.fixture.id),
        leagueId: league.id,
        season: season - 1,
        phase,
        status: 'finished',
        date: fx.fixture.date,
        homeTeamId: String(fx.teams.home.id),
        awayTeamId: String(fx.teams.away.id),
        homeTeam: fx.teams.home.name,
        awayTeam: fx.teams.away.name,
        homeGoals: fx.goals.home,
        awayGoals: fx.goals.away,
        homeHalfTimeGoals: fx.score.halftime.home,
        awayHalfTimeGoals: fx.score.halftime.away,
        round: fx.league?.round ?? undefined,
        updatedAt: now.toISOString(),
      });
      const home = teams.get(fx.teams.home.id);
      const away = teams.get(fx.teams.away.id);
      // Only attach to teams that are actually in this league's current
      // rows (i.e. have an upcoming fixture) — avoids bloating unrelated teams.
      if (!home && !away) continue;
      const entry: H2HMatch = {
        fixtureId: fx.fixture.id,
        date: fx.fixture.date,
        season: season - 1,
        phase: leaguePhaseForRound(league.id, fx.league?.round),
        homeTeam: fx.teams.home.name,
        awayTeam: fx.teams.away.name,
        homeGoals: fx.goals.home ?? 0,
        awayGoals: fx.goals.away ?? 0,
      };
      home?.matchLog.push(entry);
      away?.matchLog.push(entry);
      if (home) home.previousPlayed.push({ fx, home: true, phase: entry.phase ?? 'main' });
      if (away) away.previousPlayed.push({ fx, home: false, phase: entry.phase ?? 'main' });
    }

    const rankingNeeded = [...teams.values()].some(
      (team) =>
        team.next &&
        canUseLeagueRanking(league.id, team.next.round, team.next.phase),
    );
    const standings = rankingNeeded
      ? await fetchLeagueStandings(league.id, season)
      : new Map<number, number>();

    for (const t of teams.values()) {
      // Only include teams that have an upcoming fixture within the 7-day window.
      if (!t.next) continue;

      // Sort played most-recent first.
      const phase = t.next.phase ?? 'main';
      const played = [...t.played]
        .filter((match) => match.phase === phase)
        .sort((a, b) => b.fx.fixture.date.localeCompare(a.fx.fixture.date));

      // Latest-5 overall W/D/L results (most recent first).
      const form = played.slice(0, 5).map(({ fx, home }) => {
        const gh = fx.goals.home ?? 0;
        const ga = fx.goals.away ?? 0;
        return outcomeFor(home ? gh : ga, home ? ga : gh);
      });

      const seasonHist = emptyHistory();
      for (const { fx, home } of played) {
        const results = fixtureToResults(fx, home);
        for (const k of METRIC_KEYS) {
          seasonHist[k].push({
            fixtureId: fx.fixture.id,
            date: fx.fixture.date,
            opponent: home ? fx.teams.away.name : fx.teams.home.name,
            hit: results[k],
            teamFirstHalfGoals: home
              ? fx.score.halftime.home
              : fx.score.halftime.away,
            opponentFirstHalfGoals: home
              ? fx.score.halftime.away
              : fx.score.halftime.home,
            teamSecondHalfGoals:
              fx.score.halftime.home !== null && fx.score.halftime.away !== null
                ? (home ? fx.goals.home : fx.goals.away) -
                  (home ? fx.score.halftime.home : fx.score.halftime.away)
                : null,
            opponentSecondHalfGoals:
              fx.score.halftime.home !== null && fx.score.halftime.away !== null
                ? (home ? fx.goals.away : fx.goals.home) -
                  (home ? fx.score.halftime.away : fx.score.halftime.home)
                : null,
          });
        }
      }

      const lastNHist = emptyHistory();
      for (const k of METRIC_KEYS) lastNHist[k] = seasonHist[k].slice(0, 10);

      const previousPhasePlayed = t.previousPlayed
        .filter((match) => match.phase === phase)
        .sort((a, b) => b.fx.fixture.date.localeCompare(a.fx.fixture.date));
      const previousHist = emptyHistory();
      for (const { fx, home } of previousPhasePlayed) {
        const results = fixtureToResults(fx, home);
        for (const k of METRIC_KEYS) {
          previousHist[k].push({
            fixtureId: fx.fixture.id,
            date: fx.fixture.date,
            opponent: home ? fx.teams.away.name : fx.teams.home.name,
            hit: results[k],
            teamFirstHalfGoals: home ? fx.score.halftime.home : fx.score.halftime.away,
            opponentFirstHalfGoals: home ? fx.score.halftime.away : fx.score.halftime.home,
            teamSecondHalfGoals:
              fx.score.halftime.home !== null && fx.score.halftime.away !== null
                ? (home ? fx.goals.home : fx.goals.away) -
                  (home ? fx.score.halftime.home : fx.score.halftime.away)
                : null,
            opponentSecondHalfGoals:
              fx.score.halftime.home !== null && fx.score.halftime.away !== null
                ? (home ? fx.goals.away : fx.goals.home) -
                  (home ? fx.score.halftime.away : fx.score.halftime.home)
                : null,
          });
        }
      }

      const implied = impliedForTeam(oddsMap, t.next, t.name);

      const matchLog = [...t.matchLog]
        .filter((match) => matchBelongsToLeaguePhase(league.id, phase, match.phase))
        .sort((a, b) => b.date.localeCompare(a.date));

      const rankingAllowed = canUseLeagueRanking(
        league.id,
        t.next.round,
        phase,
      );
      const teamRank = rankingAllowed ? standings.get(t.id) : undefined;
      const opponentRank = rankingAllowed
        ? standings.get(t.next.opponentId)
        : undefined;

      const row: TeamStatRow = {
        teamId: t.id,
        teamName: t.name,
        leagueId: league.id,
        leagueName: leagueNameForPhase(league.id, phase),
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
      };
      rows.push(row);
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    source: 'api-football',
    season,
    rows,
    matches,
    upcomingMatches,
    fetchedLeagueIds,
    incompleteLeagueIds: [...new Set(incompleteLeagueIds)],
  };
}
