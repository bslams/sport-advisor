import {
  MetricKey,
  METRIC_KEYS,
  METRIC_LABELS,
  HEAD_TO_HEAD_DIRECTIONAL_PAIRS,
  CombinedMetricKey as SharedCombinedMetricKey,
  COMBINED_METRIC_LABELS,
  ScanCriteria,
  TeamStatRow,
} from '../../shared/types';
import {
  aggregateMetric,
  formPoints,
  getCriteriaMetricStat,
  metricQualifies,
  recommendedMetrics,
} from '../../shared/stats';
import {
  currentSeason,
  formatRound,
  formatTeamWithRank,
  leagueById,
  matchBelongsToLeaguePhase,
} from '../../shared/leagues';

export type CombinedMetricKey =
  | SharedCombinedMetricKey
  | 'score1HOver2H'
  | 'score2HOver1H';

const DISPLAY_COMBINED_METRIC_LABELS: Record<CombinedMetricKey, string> = {
  ...COMBINED_METRIC_LABELS,
  score1HOver2H: 'Score in 1st-half over than 2nd',
  score2HOver1H: 'Score in 2nd-half over than 1st',
};

export type DisplayMetricKey = MetricKey | CombinedMetricKey;

export const COMBINED_METRIC_KEYS: CombinedMetricKey[] = [
  'scoreBothH',
  'noScoreBothH',
  'cleanSheetBothH',
  'noCleanSheetBothH',
];

export const HALF_COMPARISON_KEYS: CombinedMetricKey[] = [
  'score1HOver2H',
  'score2HOver1H',
];

export const DISPLAY_METRIC_KEYS: DisplayMetricKey[] = [
  ...METRIC_KEYS.slice(0, METRIC_KEYS.indexOf('bttsYes')),
  ...COMBINED_METRIC_KEYS,
  ...METRIC_KEYS.slice(METRIC_KEYS.indexOf('bttsYes')),
];

const COMBINED_METRIC_SOURCE_KEYS: Partial<
  Record<CombinedMetricKey, [MetricKey, MetricKey]>
> = {
  scoreBothH: ['score1H', 'score2H'],
  noScoreBothH: ['noScore1H', 'noScore2H'],
  cleanSheetBothH: ['cleanSheet1H', 'cleanSheet2H'],
  noCleanSheetBothH: ['noCleanSheet1H', 'noCleanSheet2H'],
};

export function displayMetricLabel(key: DisplayMetricKey): string {
  return key in DISPLAY_COMBINED_METRIC_LABELS
    ? DISPLAY_COMBINED_METRIC_LABELS[key as CombinedMetricKey]
    : METRIC_LABELS[key as MetricKey];
}

export function displayMetricStat(
  row: TeamStatRow,
  key: DisplayMetricKey,
  criteria: ScanCriteria,
) {
  if (
    !COMBINED_METRIC_KEYS.includes(key as CombinedMetricKey) &&
    !HALF_COMPARISON_KEYS.includes(key as CombinedMetricKey)
  ) {
    return getCriteriaMetricStat(row, key as MetricKey, criteria);
  }

  if (key === 'score1HOver2H' || key === 'score2HOver1H') {
    const source = getCriteriaMetricStat(row, 'score1H', criteria);
    const history = source.history.map((match) => {
      const first = match.teamFirstHalfGoals;
      const second = match.teamSecondHalfGoals;
      return {
        ...match,
        hit:
          first === null ||
          first === undefined ||
          second === null ||
          second === undefined
            ? null
            : key === 'score1HOver2H'
              ? first > second
              : second > first,
      };
    });
    return aggregateMetric(history, null);
  }
  const [firstKey, secondKey] =
    COMBINED_METRIC_SOURCE_KEYS[key as CombinedMetricKey]!;
  const first = getCriteriaMetricStat(row, firstKey, criteria);
  const second = getCriteriaMetricStat(row, secondKey, criteria);
  const secondByFixture = new Map(
    second.history.map((match) => [match.fixtureId, match]),
  );
  const history = first.history.map((match) => {
    const counterpart = secondByFixture.get(match.fixtureId);
    return {
      ...match,
      hit:
        match.hit === null || counterpart?.hit === null || counterpart === undefined
          ? null
          : match.hit && counterpart.hit,
    };
  });
  return aggregateMetric(history, first.impliedPercent);
}

export function headToHeadDirectionalLabels(
  home: TeamStatRow,
  away: TeamStatRow,
  criteria: ScanCriteria,
): string[] {
  const qualifiesFor = (row: TeamStatRow, key: MetricKey) =>
    criteria.enabledMetrics[key] &&
    metricQualifies(displayMetricStat(row, key, criteria), criteria.threshold);
  const labels: string[] = [];

  for (const [homeMetric, awayMetric] of HEAD_TO_HEAD_DIRECTIONAL_PAIRS) {
    if (qualifiesFor(home, homeMetric) && qualifiesFor(away, awayMetric)) {
      labels.push(
        `${displayMetricLabel(homeMetric)} (home)`,
        `${displayMetricLabel(awayMetric)} (away)`,
      );
    }
    if (qualifiesFor(away, homeMetric) && qualifiesFor(home, awayMetric)) {
      labels.push(
        `${displayMetricLabel(homeMetric)} (away)`,
        `${displayMetricLabel(awayMetric)} (home)`,
      );
    }
  }

  return labels;
}

export function recommendedDisplayMetrics(
  row: TeamStatRow,
  criteria: ScanCriteria,
): DisplayMetricKey[] {
  return [
    ...recommendedMetrics(row, criteria),
    ...HALF_COMPARISON_KEYS.filter((key) =>
      metricQualifies(displayMetricStat(row, key, criteria), criteria.threshold),
    ),
    ...COMBINED_METRIC_KEYS.filter((key) =>
      metricQualifies(displayMetricStat(row, key, criteria), criteria.threshold),
    ),
  ];
}

/** "No clean sheet ..." metrics are only shown alongside other qualifying metrics. */
const NO_CLEAN_SHEET_KEYS: DisplayMetricKey[] = [
  'noCleanSheet1H',
  'noCleanSheet2H',
  'noCleanSheetFT',
  'noCleanSheetBothH',
];

export function isNoCleanSheetKey(key: DisplayMetricKey): boolean {
  return NO_CLEAN_SHEET_KEYS.includes(key);
}

/** Accepts plain or directional labels, e.g. "No clean sheet full-time (home)". */
export function isNoCleanSheetLabel(label: string): boolean {
  const metricLabel = label.replace(/ \((home|away)\)$/, '');
  return NO_CLEAN_SHEET_KEYS.some((key) => displayMetricLabel(key) === metricLabel);
}

/** True when a team qualifies, but only for "No clean sheet ..." metrics. */
export function hasOnlyNoCleanSheetRecommendations(
  row: TeamStatRow,
  criteria: ScanCriteria,
): boolean {
  const recommended = recommendedDisplayMetrics(row, criteria);
  return recommended.length > 0 && recommended.every(isNoCleanSheetKey);
}

export type ResultsFilters = {
  team: string;
  next: string;
  recommend: string;
  h2h: string;
  form: string;
  opposingForm: string;
  metrics: Record<DisplayMetricKey, string>;
};

export function emptyResultsFilters(): ResultsFilters {
  return {
    team: '',
    next: '',
    recommend: '',
    h2h: '',
    form: '',
    opposingForm: '',
    metrics: DISPLAY_METRIC_KEYS.reduce(
      (acc, key) => ({ ...acc, [key]: '' }),
      {} as Record<DisplayMetricKey, string>,
    ),
  };
}

export type ResultsSortColumn =
  | 'team'
  | 'next'
  | 'form'
  | 'recommend'
  | DisplayMetricKey;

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
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizeSearchQuery(value: string): string {
  return searchableText(value);
}

export function normalizeTeamForMatch(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

const TEAM_STOP_WORDS = new Set([
  'fc', 'afc', 'cf', 'sc', 'ac', 'as', 'club', 'football', 'fk', 'pae', 'gfs',
  'nps', 'aps', 'ao', 'the', 'of',
]);

function teamTokens(value: string): string[] {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t && !TEAM_STOP_WORDS.has(t));
}

function tokenLike(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  return a.startsWith(b) || b.startsWith(a) || a.slice(0, 5) === b.slice(0, 5);
}

/** Loose team-name comparison tolerant of provider spelling differences. */
export function teamNamesLikelySame(left: string, right: string): boolean {
  if (normalizeTeamForMatch(left) === normalizeTeamForMatch(right)) return true;
  const l = teamTokens(left);
  const r = teamTokens(right);
  if (l.length === 0 || r.length === 0) return false;
  const [short, long] = l.length <= r.length ? [l, r] : [r, l];
  return short.every((s) => long.some((t) => tokenLike(s, t)));
}

/**
 * Find the row of the next-fixture opponent. Providers (notably for Greek and
 * Scottish leagues) can use different fixture ids per team row and spell
 * club names differently, so fall back progressively.
 */
export function findOpponentRow(
  row: TeamStatRow,
  allRows: TeamStatRow[],
): TeamStatRow | undefined {
  const fixture = row.nextFixture;
  if (!fixture) return undefined;
  const sameLeague = allRows.filter(
    (c) => c.leagueId === row.leagueId && c !== row && c.teamId !== row.teamId,
  );
  const opp = normalizeTeamForMatch(fixture.opponent);
  const day = fixture.date.slice(0, 10);
  return (
    sameLeague.find((c) => c.nextFixture?.fixtureId === fixture.fixtureId) ??
    sameLeague.find((c) => normalizeTeamForMatch(c.teamName) === opp) ??
    sameLeague.find(
      (c) =>
        c.nextFixture?.date.slice(0, 10) === day &&
        c.nextFixture.home !== fixture.home &&
        teamNamesLikelySame(c.nextFixture.opponent, row.teamName),
    ) ??
    sameLeague.find((c) => teamNamesLikelySame(c.teamName, fixture.opponent))
  );
}

function teamSearchAliases(teamName: string): string[] {
  const normalized = teamName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (normalized === 'america') return ['club america'];
  if (normalized === 'monterrey') return ['montarrey'];
  return [];
}

function resultTeamSearchText(row: TeamStatRow): string {
  return searchableText(
    formatTeamWithRank(row.teamName, row.teamRank),
    row.teamName,
    ...teamSearchAliases(row.teamName),
    row.teamRank,
    row.leagueName,
    leagueById(row.leagueId)?.country,
    row.nextFixture?.home ? 'home' : row.nextFixture ? 'away' : undefined,
    ...(row.form ?? []),
  );
}

function resultNextMatchSearchText(row: TeamStatRow): string {
  const fixture = row.nextFixture;
  if (!fixture) return 'no upcoming fixture';
  return searchableText(
    `vs ${formatTeamWithRank(fixture.opponent, fixture.opponentRank)}`,
    fixture.opponent,
    ...teamSearchAliases(fixture.opponent),
    fixture.opponentRank,
    fixture.home ? 'home' : 'away',
    formatFixtureDate(fixture.date),
    fixture.date,
    formatRound(fixture.round),
  );
}

function resultRecommendationSearchText(
  row: TeamStatRow,
  criteria: ScanCriteria,
): string {
  return searchableText(
    ...recommendedDisplayMetrics(row, criteria).flatMap((key) => [
      displayMetricLabel(key),
      key,
    ]),
  );
}

function resultHeadToHeadSearchText(row: TeamStatRow): string {
  const fixture = row.nextFixture;
  const matchLog = row.h2hMatchLog ?? row.matchLog;
  if (!fixture || !matchLog) return 'no head to head result';
  const phase = fixture.phase ?? 'main';
  const meetings = matchLog.filter(
    (match) =>
      matchBelongsToLeaguePhase(row.leagueId, phase, match.phase) &&
      ((match.homeTeam === row.teamName && match.awayTeam === fixture.opponent) ||
        (match.homeTeam === fixture.opponent && match.awayTeam === row.teamName)),
  );
  return searchableText(
    ...meetings.flatMap((match) => [
      formatFixtureDate(match.date),
      match.date,
      match.homeTeam,
      match.awayTeam,
      match.homeGoals,
      match.awayGoals,
      `${match.homeGoals}:${match.awayGoals}`,
      match.homeGoals > match.awayGoals
        ? match.homeTeam === row.teamName
          ? 'win'
          : 'loss'
        : match.homeGoals < match.awayGoals
          ? match.awayTeam === row.teamName
            ? 'win'
            : 'loss'
          : 'draw',
    ]),
  );
}

function resultFormSearchText(row: TeamStatRow): string {
  const matches = row.matchLog ?? [];
  const season = currentSeason();
  return searchableText(
    ...(row.form ?? []).flatMap((outcome) => [
      outcome,
      outcome === 'W' ? 'win' : outcome === 'L' ? 'loss' : 'draw',
    ]),
    ...matches
      .filter((match) => match.season === season)
      .slice(0, 5)
      .flatMap((match) => [
        formatFixtureDate(match.date),
        match.date,
        match.homeTeam,
        match.awayTeam,
        match.homeGoals,
        match.awayGoals,
        `${match.homeGoals}:${match.awayGoals}`,
      ]),
  );
}

function resultOpposingFormSearchText(
  row: TeamStatRow,
  allRows: TeamStatRow[],
): string {
  const fixture = row.nextFixture;
  if (!fixture) return 'no opposing form';

  const opponentRow = findOpponentRow(row, allRows);

  return opponentRow
    ? resultFormSearchText(opponentRow)
    : 'no opposing form';
}

function sortValue(
  row: TeamStatRow,
  column: ResultsSortColumn,
  criteria: ScanCriteria,
): number | string | null {
  if (column === 'team') return row.teamName.toLowerCase();
  if (column === 'next') {
    return row.nextFixture?.date
      ? new Date(row.nextFixture.date).getTime()
      : null;
  }
  if (column === 'form') {
    const form = row.form ?? [];
    return form.length > 0 ? formPoints(form) : null;
  }
  if (column === 'recommend') {
    return recommendedDisplayMetrics(row, criteria).length;
  }
  return displayMetricStat(row, column, criteria).percent;
}

export function filterAndSortResults(
  rows: TeamStatRow[],
  criteria: ScanCriteria,
  filters: ResultsFilters,
  sortColumn: ResultsSortColumn,
  sortDir: 'asc' | 'desc',
  allRows: TeamStatRow[] = rows,
): TeamStatRow[] {
  const result = rows.filter((row) => {
    if (hasOnlyNoCleanSheetRecommendations(row, criteria)) return false;
    if (
      filters.team &&
      !resultTeamSearchText(row).includes(normalizeSearchQuery(filters.team))
    ) {
      return false;
    }
    if (filters.next) {
      if (!resultNextMatchSearchText(row).includes(normalizeSearchQuery(filters.next))) {
        return false;
      }
    }
    if (
      filters.recommend &&
      !resultRecommendationSearchText(row, criteria).includes(
        normalizeSearchQuery(filters.recommend),
      )
    ) {
      return false;
    }
    if (
      filters.h2h &&
      !resultHeadToHeadSearchText(row).includes(normalizeSearchQuery(filters.h2h))
    ) {
      return false;
    }
    if (
      filters.form &&
      !resultFormSearchText(row).includes(normalizeSearchQuery(filters.form))
    ) {
      return false;
    }
    if (
      filters.opposingForm &&
      !resultOpposingFormSearchText(row, allRows).includes(
        normalizeSearchQuery(filters.opposingForm),
      )
    ) {
      return false;
    }
    for (const key of DISPLAY_METRIC_KEYS) {
      const minimum = filters.metrics[key];
      if (minimum !== '') {
        const percent = displayMetricStat(row, key, criteria).percent;
        if (percent === null || percent < Number(minimum)) return false;
      }
    }
    return true;
  });

  const direction = sortDir === 'asc' ? 1 : -1;

  return result.sort((a, b) => {
    if (sortColumn === 'next') {
      const aDate = a.nextFixture?.date
        ? new Date(a.nextFixture.date).getTime()
        : Number.MAX_SAFE_INTEGER;
      const bDate = b.nextFixture?.date
        ? new Date(b.nextFixture.date).getTime()
        : Number.MAX_SAFE_INTEGER;

      if (aDate !== bDate) {
        return (aDate - bDate) * direction;
      }

      const aFixtureId = a.nextFixture?.fixtureId ?? Number.MAX_SAFE_INTEGER;
      const bFixtureId = b.nextFixture?.fixtureId ?? Number.MAX_SAFE_INTEGER;
      if (aFixtureId !== bFixtureId) {
        return (aFixtureId - bFixtureId) * direction;
      }

      const aHomeOrder = a.nextFixture?.home ? 0 : 1;
      const bHomeOrder = b.nextFixture?.home ? 0 : 1;
      if (aHomeOrder !== bHomeOrder) {
        return (aHomeOrder - bHomeOrder) * direction;
      }

      return a.teamName.localeCompare(b.teamName) * direction;
    }

    const valueA = sortValue(a, sortColumn, criteria);
    const valueB = sortValue(b, sortColumn, criteria);
    const aMissing = valueA === null;
    const bMissing = valueB === null;
    if (aMissing && bMissing) return 0;
    if (aMissing) return 1;
    if (bMissing) return -1;
    if (typeof valueA === 'string' && typeof valueB === 'string') {
      return valueA.localeCompare(valueB) * direction;
    }
    return ((valueA as number) - (valueB as number)) * direction;
  });
}
