import {
  MetricKey,
  METRIC_KEYS,
  METRIC_LABELS,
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

export type CombinedMetricKey =
  | 'scoreBothH'
  | 'noScoreBothH'
  | 'cleanSheetBothH'
  | 'noCleanSheetBothH';

export type DisplayMetricKey = MetricKey | CombinedMetricKey;

export const COMBINED_METRIC_KEYS: CombinedMetricKey[] = [
  'scoreBothH',
  'noScoreBothH',
  'cleanSheetBothH',
  'noCleanSheetBothH',
];

export const COMBINED_METRIC_LABELS: Record<CombinedMetricKey, string> = {
  scoreBothH: 'Score both halves',
  noScoreBothH: 'No score both halves',
  cleanSheetBothH: 'Clean sheet both halves',
  noCleanSheetBothH: 'No clean sheet both halves',
};

export const DISPLAY_METRIC_KEYS: DisplayMetricKey[] = [
  ...METRIC_KEYS.slice(0, METRIC_KEYS.indexOf('bttsYes')),
  ...COMBINED_METRIC_KEYS,
  ...METRIC_KEYS.slice(METRIC_KEYS.indexOf('bttsYes')),
];

const COMBINED_METRIC_SOURCE_KEYS: Record<
  CombinedMetricKey,
  [MetricKey, MetricKey]
> = {
  scoreBothH: ['score1H', 'score2H'],
  noScoreBothH: ['noScore1H', 'noScore2H'],
  cleanSheetBothH: ['cleanSheet1H', 'cleanSheet2H'],
  noCleanSheetBothH: ['noCleanSheet1H', 'noCleanSheet2H'],
};

export function displayMetricLabel(key: DisplayMetricKey): string {
  return key in COMBINED_METRIC_LABELS
    ? COMBINED_METRIC_LABELS[key as CombinedMetricKey]
    : METRIC_LABELS[key as MetricKey];
}

export function displayMetricStat(
  row: TeamStatRow,
  key: DisplayMetricKey,
  criteria: ScanCriteria,
) {
  if (!COMBINED_METRIC_KEYS.includes(key as CombinedMetricKey)) {
    return getCriteriaMetricStat(row, key as MetricKey, criteria);
  }

  const [firstKey, secondKey] =
    COMBINED_METRIC_SOURCE_KEYS[key as CombinedMetricKey];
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

export function recommendedDisplayMetrics(
  row: TeamStatRow,
  criteria: ScanCriteria,
): DisplayMetricKey[] {
  return [
    ...recommendedMetrics(row, criteria),
    ...COMBINED_METRIC_KEYS.filter((key) =>
      metricQualifies(displayMetricStat(row, key, criteria), criteria.threshold),
    ),
  ];
}

export type ResultsFilters = {
  team: string;
  next: string;
  recommend: string;
  metrics: Record<DisplayMetricKey, string>;
};

export function emptyResultsFilters(): ResultsFilters {
  return {
    team: '',
    next: '',
    recommend: '',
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
): TeamStatRow[] {
  const result = rows.filter((row) => {
    if (
      filters.team &&
      !row.teamName.toLowerCase().includes(filters.team.toLowerCase()) &&
      !row.leagueName.toLowerCase().includes(filters.team.toLowerCase())
    ) {
      return false;
    }
    if (filters.next) {
      const opponent = row.nextFixture?.opponent?.toLowerCase() ?? '';
      if (!opponent.includes(filters.next.toLowerCase())) return false;
    }
    if (
      filters.recommend &&
      !recommendedDisplayMetrics(row, criteria).some((key) =>
        displayMetricLabel(key)
          .toLowerCase()
          .includes(filters.recommend.toLowerCase()),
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
