import {
  isFixtureWithinCalendarDays,
  isFixtureUpcomingWithinCalendarDays,
  metricQualifies,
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
import {
  COMBINED_METRIC_KEYS,
  displayMetricLabel,
  displayMetricStat,
  HALF_COMPARISON_KEYS,
  type DisplayMetricKey,
} from './resultsView';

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

export function previousMeetingsForRow(row: TeamStatRow) {
  const fixture = row.nextFixture;
  const matchLog = row.h2hMatchLog ?? row.matchLog;
  if (!fixture || !matchLog) return [];
  const phase = fixture.phase ?? 'main';
  return matchLog
    .filter(
      (match) =>
        matchBelongsToLeaguePhase(row.leagueId, phase, match.phase) &&
        ((match.homeTeam === row.teamName &&
          match.awayTeam === fixture.opponent) ||
          (match.homeTeam === fixture.opponent &&
            match.awayTeam === row.teamName)),
    )
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .slice(0, 5)
    .map((match) => ({
      date: match.date,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      homeGoals: match.homeGoals,
      awayGoals: match.awayGoals,
    }));
}

export function latestMatchesForRow(row: TeamStatRow) {
  const matches = row.matchLog ?? [];
  const currentSeason = matches.reduce(
    (latest, match) => Math.max(latest, match.season),
    Number.NEGATIVE_INFINITY,
  );

  return matches
    .filter((match) => match.season === currentSeason)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .slice(0, 5)
    .map((match) => ({
      date: match.date,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      homeGoals: match.homeGoals,
      awayGoals: match.awayGoals,
    }));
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
  showAllMatchesOfDay = false,
}: {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
  daysAhead?: number;
  scope?: HeadToHeadScope;
  from?: Date;
  showAllMatchesOfDay?: boolean;
}): HeadToHeadRow[] {
  const sourceRows =
    scope === 'season' && allRows
      ? allRows.filter(
          (row) =>
            (showAllMatchesOfDay
              ? isFixtureWithinCalendarDays(
                  row.nextFixture?.date,
                  daysAhead,
                  from,
                )
              : isFixtureUpcomingWithinCalendarDays(
                  row.nextFixture?.date,
                  daysAhead,
                  from,
                )) &&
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

    const recommendationMetrics = (row: TeamStatRow): DisplayMetricKey[] => {
      const baseMetrics = METRIC_KEYS.filter(
        (key) =>
          criteria.enabledMetrics[key] &&
          metricQualifies(
            displayMetricStat(
              row,
              key,
              scope === 'season' ? { ...criteria, lastN: NaN } : criteria,
            ),
            criteria.threshold,
          ),
      );
      const additionalMetrics = [
        ...COMBINED_METRIC_KEYS,
        ...HALF_COMPARISON_KEYS,
      ].filter((key) =>
        metricQualifies(
          displayMetricStat(
            row,
            key,
            scope === 'season' ? { ...criteria, lastN: NaN } : criteria,
          ),
          criteria.threshold,
        ),
      );
      return [...baseMetrics, ...additionalMetrics];
    };

    const recA = recommendationMetrics(a);
    const recB = recommendationMetrics(b);

    const home = a.nextFixture?.home ? a : b;
    const away = home === a ? b : a;
    const homeRecs = recommendationMetrics(home);
    const awayRecs = recommendationMetrics(away);
    const specialMatches = new Set<string>();
    let hasDirectionalMatch = false;
    const qualifiesFor = (
      row: TeamStatRow,
      metric: DisplayMetricKey,
    ): boolean => {
      if (
        metric in criteria.enabledMetrics &&
        !criteria.enabledMetrics[metric as keyof typeof criteria.enabledMetrics]
      ) {
        return false;
      }
      return metricQualifies(
        displayMetricStat(
          row,
          metric,
          scope === 'season' ? { ...criteria, lastN: NaN } : criteria,
        ),
        criteria.threshold,
      );
    };

    if (
      homeRecs.includes('scoreFT') &&
      awayRecs.includes('noCleanSheetFT')
    ) {
      hasDirectionalMatch = true;
      specialMatches.add(`${METRIC_LABELS.scoreFT} (home)`);
      specialMatches.add(`${METRIC_LABELS.noCleanSheetFT} (away)`);
    }
    if (
      awayRecs.includes('scoreFT') &&
      homeRecs.includes('noCleanSheetFT')
    ) {
      hasDirectionalMatch = true;
      specialMatches.add(`${METRIC_LABELS.scoreFT} (away)`);
      specialMatches.add(`${METRIC_LABELS.noCleanSheetFT} (home)`);
    }
    const addBuddyLabels = (
      homeMetric: DisplayMetricKey,
      awayMetric: DisplayMetricKey,
    ) => {
      if (qualifiesFor(home, homeMetric) && qualifiesFor(away, awayMetric)) {
        hasDirectionalMatch = true;
        specialMatches.add(`${displayMetricLabel(homeMetric)} (home)`);
        specialMatches.add(`${displayMetricLabel(awayMetric)} (away)`);
      }
      if (qualifiesFor(away, homeMetric) && qualifiesFor(home, awayMetric)) {
        hasDirectionalMatch = true;
        specialMatches.add(`${displayMetricLabel(homeMetric)} (away)`);
        specialMatches.add(`${displayMetricLabel(awayMetric)} (home)`);
      }
    };

    // Directional buddy recommendations are intentionally independent from
    // shared same-key matches: one team can qualify for the scoring metric
    // while the opponent qualifies for the conceding metric.
    addBuddyLabels('win1H', 'loss1H');
    addBuddyLabels('win2H', 'loss2H');
    addBuddyLabels('score1H', 'noCleanSheet1H');
    addBuddyLabels('score2H', 'noCleanSheet2H');

    // Keep a directional recommendation when only one side has one of the
    // four requested buddy metrics, but the opponent still qualifies for a
    // different metric. This preserves the useful side-specific signal
    // without incorrectly claiming the exact buddy combination.
    const addDirectionalFallback = (
      metric: DisplayMetricKey,
      buddyMetric: DisplayMetricKey,
    ) => {
      const hasOtherRecommendation = (
        recommendations: DisplayMetricKey[],
      ) =>
        recommendations.some(
          (candidate) => candidate !== metric && candidate !== buddyMetric,
        );

      if (
        qualifiesFor(home, metric) &&
        hasOtherRecommendation(awayRecs)
      ) {
        specialMatches.add(`${displayMetricLabel(metric)} (home)`);
      }
      if (
        qualifiesFor(away, metric) &&
        hasOtherRecommendation(homeRecs)
      ) {
        specialMatches.add(`${displayMetricLabel(metric)} (away)`);
      }
    };

    addDirectionalFallback('win1H', 'loss1H');
    addDirectionalFallback('win2H', 'loss2H');
    addDirectionalFallback('score1H', 'noCleanSheet1H');
    addDirectionalFallback('score2H', 'noCleanSheet2H');
    addDirectionalFallback('loss1H', 'win1H');
    addDirectionalFallback('loss2H', 'win2H');
    addDirectionalFallback('noScore1H', 'score1H');
    addDirectionalFallback('noScore2H', 'score2H');
    addDirectionalFallback('noScoreFT', 'scoreFT');
    addDirectionalFallback('noCleanSheet1H', 'cleanSheet1H');
    addDirectionalFallback('noCleanSheet2H', 'cleanSheet2H');
    addDirectionalFallback('noCleanSheetFT', 'cleanSheetFT');

    // Keep directional labels for any metric that matters on one side when the
    // opposing team still has at least one qualifying recommendation.
    const addAnyDirectionalLabel = (metric: DisplayMetricKey) => {
      if (qualifiesFor(home, metric) && awayRecs.length > 0) {
        specialMatches.add(`${displayMetricLabel(metric)} (home)`);
      }
      if (qualifiesFor(away, metric) && homeRecs.length > 0) {
        specialMatches.add(`${displayMetricLabel(metric)} (away)`);
      }
    };

    for (const metric of [
      ...METRIC_KEYS,
      ...COMBINED_METRIC_KEYS,
      ...HALF_COMPARISON_KEYS,
    ]) {
      addAnyDirectionalLabel(metric);
    }

    // Clean-sheet recommendations are also useful directionally when both
    // teams have at least one qualifying recommendation, even if they do not
    // share the same clean-sheet metric.
    const addCleanSheetDirectionalLabels = (
      metric: DisplayMetricKey,
    ) => {
      if (qualifiesFor(home, metric) && awayRecs.length > 0) {
        specialMatches.add(`${displayMetricLabel(metric)} (home)`);
      }
      if (qualifiesFor(away, metric) && homeRecs.length > 0) {
        specialMatches.add(`${displayMetricLabel(metric)} (away)`);
      }
    };

    addCleanSheetDirectionalLabels('cleanSheet1H');
    addCleanSheetDirectionalLabels('cleanSheet2H');
    addCleanSheetDirectionalLabels('cleanSheetFT');

    const sharedMetricLabels = [
      ...METRIC_KEYS,
      ...COMBINED_METRIC_KEYS,
      ...HALF_COMPARISON_KEYS,
    ]
      .filter((key) => recA.includes(key) && recB.includes(key))
      .map((key) => displayMetricLabel(key));
    if (sharedMetricLabels.length === 0 && !hasDirectionalMatch) continue;

    const matched = Array.from(
      new Set([
        ...sharedMetricLabels,
        ...specialMatches,
      ]),
    ).sort((a, b) => {
      const recommendationOrder = (label: string) =>
        label.endsWith(' (home)') ? 1 : label.endsWith(' (away)') ? 2 : 0;
      return recommendationOrder(a) - recommendationOrder(b);
    }    );
    if (matched.length === 0) continue;
    const phase = home.nextFixture?.phase ?? 'main';
    const h2h = (home.h2hMatchLog ?? home.matchLog ?? [])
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
