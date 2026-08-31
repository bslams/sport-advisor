import {
  getMetricStat,
  isFixtureUpcomingWithinCalendarDays,
  metricQualifies,
  recommendedMetrics,
} from '../../shared/stats';
import {
  formatRound,
  formatTeamWithRank,
  leagueById,
  matchBelongsToLeaguePhase,
} from '../../shared/leagues';
import {
  METRIC_KEYS,
  METRIC_LABELS,
  ScanCriteria,
  TeamStatRow,
} from '../../shared/types';

export type HeadToHeadScope = 'latest' | 'season';

export function leagueCountryName(leagueId: number): string {
  const country = leagueById(leagueId)?.country;
  return country && country !== 'World' ? country : '';
}

export interface HeadToHeadRow {
  fixtureId: number;
  leagueId: number;
  leagueName: string;
  home: TeamStatRow;
  away: TeamStatRow;
  date: string;
  matched: string[];
  h2h: {
    date: string;
    homeTeam: string;
    awayTeam: string;
    homeGoals: number;
    awayGoals: number;
  }[];
}

function formatFixtureDate(date: string): string {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleString('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function searchableText(...values: Array<string | number | undefined | null>): string {
  return values
    .filter((value) => value !== undefined && value !== null)
    .join(' ')
    .toLowerCase();
}

export function headToHeadSearchText(pair: HeadToHeadRow): {
  league: string;
  next: string;
  recommend: string;
  h2h: string;
} {
  const nextFixture = pair.home.nextFixture;
  const next = searchableText(
    formatTeamWithRank(pair.home.teamName, pair.home.teamRank),
    formatTeamWithRank(pair.away.teamName, pair.away.teamRank),
    pair.home.teamName,
    pair.away.teamName,
    pair.home.teamRank,
    pair.away.teamRank,
    '(Home)',
    '(Away)',
    formatFixtureDate(pair.date),
    pair.date,
    formatRound(nextFixture?.round),
  );
  const h2h = searchableText(
    ...pair.h2h.flatMap((match) => [
      formatFixtureDate(match.date),
      match.date,
      match.homeTeam,
      '(Home)',
      match.homeGoals,
      match.awayGoals,
      match.awayTeam,
      '(Away)',
      `${match.homeGoals}:${match.awayGoals}`,
    ]),
  );

  return {
    league: searchableText(
      pair.leagueName,
      leagueCountryName(pair.leagueId),
    ),
    next,
    recommend: searchableText(
      ...pair.matched.flatMap((label) => [label, label.toLowerCase()]),
    ),
    h2h,
  };
}

export function buildHeadToHeadRows({
  rows,
  criteria,
  allRows,
  daysAhead = 7,
  scope = 'latest',
  from = new Date(),
}: {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
  daysAhead?: number;
  scope?: HeadToHeadScope;
  from?: Date;
}): HeadToHeadRow[] {
  const sourceRows =
    scope === 'season' && allRows
      ? allRows.filter(
          (row) =>
            isFixtureUpcomingWithinCalendarDays(
              row.nextFixture?.date,
              daysAhead,
              from,
            ) &&
            (!Number.isFinite(criteria.minMatchesPlayed) ||
              row.seasonMatchesPlayed >= criteria.minMatchesPlayed),
        )
      : rows;
  const byFixture = new Map<number, TeamStatRow[]>();
  for (const row of sourceRows) {
    const fixtureId = row.nextFixture?.fixtureId;
    if (fixtureId === undefined) continue;
    const fixtureRows = byFixture.get(fixtureId) ?? [];
    fixtureRows.push(row);
    byFixture.set(fixtureId, fixtureRows);
  }

  const result: HeadToHeadRow[] = [];
  for (const [fixtureId, teamRows] of byFixture) {
    if (teamRows.length !== 2) continue;
    const [a, b] = teamRows;

    const recommendationMetrics = (row: TeamStatRow) =>
      scope === 'season'
        ? METRIC_KEYS.filter(
            (key) =>
              criteria.enabledMetrics[key] &&
              metricQualifies(
                getMetricStat(row.season, key),
                criteria.threshold,
              ),
          )
        : recommendedMetrics(row, criteria);

    const recA = recommendationMetrics(a);
    const recB = recommendationMetrics(b);

    const home = a.nextFixture?.home ? a : b;
    const away = home === a ? b : a;
    const homeRecs = recommendationMetrics(home);
    const awayRecs = recommendationMetrics(away);
    const specialMatches = new Set<string>();

    if (
      homeRecs.includes('scoreFT') &&
      awayRecs.includes('noCleanSheetFT')
    ) {
      specialMatches.add(`${METRIC_LABELS.scoreFT} (home)`);
      specialMatches.add(`${METRIC_LABELS.noCleanSheetFT} (away)`);
    }
    if (
      awayRecs.includes('scoreFT') &&
      homeRecs.includes('noCleanSheetFT')
    ) {
      specialMatches.add(`${METRIC_LABELS.scoreFT} (away)`);
      specialMatches.add(`${METRIC_LABELS.noCleanSheetFT} (home)`);
    }

    const matched = Array.from(
      new Set([
        ...METRIC_KEYS.filter((key) => recA.includes(key) && recB.includes(key)).map(
          (key) => METRIC_LABELS[key],
        ),
        ...specialMatches,
      ]),
    );
    if (matched.length === 0) continue;
    const phase = home.nextFixture?.phase ?? 'main';
    const h2h = (home.matchLog ?? [])
      .filter(
        (match) =>
          matchBelongsToLeaguePhase(home.leagueId, phase, match.phase) &&
          ((match.homeTeam === home.teamName &&
            match.awayTeam === away.teamName) ||
            (match.homeTeam === away.teamName &&
              match.awayTeam === home.teamName)),
      )
      .sort(
        (x, y) => new Date(y.date).getTime() - new Date(x.date).getTime(),
      )
      .slice(0, 5)
      .map((match) => ({
        date: match.date,
        homeTeam: match.homeTeam,
        awayTeam: match.awayTeam,
        homeGoals: match.homeGoals,
        awayGoals: match.awayGoals,
      }));

    result.push({
      fixtureId,
      leagueId: a.leagueId,
      leagueName: a.leagueName,
      home,
      away,
      date: a.nextFixture!.date,
      matched,
      h2h,
    });
  }

  return result.sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
  );
}
