import {
  MatchResult,
  MetricKey,
  MetricStat,
  METRIC_KEYS,
  ScanCriteria,
  TeamStatRow,
} from './types';

/** Build a MetricStat from a list of per-match results (most recent first). */
export function aggregateMetric(
  history: MatchResult[],
  impliedPercent: number | null,
): MetricStat {
  const withData = history.filter((h) => h.hit !== null) as (MatchResult & {
    hit: boolean;
  })[];
  const sampleSize = withData.length;
  const percent =
    sampleSize > 0
      ? Math.round((withData.filter((h) => h.hit).length / sampleSize) * 1000) / 10
      : null;

  const latest5 = history.slice(0, 5).map((h) => h.hit);

  const beatsMarket =
    percent !== null && impliedPercent !== null ? percent >= impliedPercent : false;

  return { percent, sampleSize, impliedPercent, beatsMarket, history, latest5 };
}

/** Default enabled metrics — all on. */
export function defaultEnabledMetrics(): Record<MetricKey, boolean> {
  return METRIC_KEYS.reduce(
    (acc, k) => ({ ...acc, [k]: true }),
    {} as Record<MetricKey, boolean>,
  );
}

export const DEFAULT_CRITERIA: ScanCriteria = {
  threshold: 90,
  lastN: 10,
  enabledMetrics: defaultEnabledMetrics(),
};

/**
 * A metric "qualifies" when it has data, its percent >= threshold, AND
 * (when odds exist) it beats the bookmaker implied probability. When no odds
 * are available we fall back to the raw threshold check only.
 */
export function metricQualifies(stat: MetricStat, threshold: number): boolean {
  if (stat.percent === null) return false;
  if (stat.percent < threshold) return false;
  if (stat.impliedPercent !== null) return stat.beatsMarket;
  return true;
}

/**
 * OR-matching: a team row qualifies if ANY enabled metric qualifies on its
 * last-N window. If the user cleared inputs (threshold/lastN invalid), the
 * caller should treat the result as "don't display".
 */
export function rowQualifies(row: TeamStatRow, criteria: ScanCriteria): boolean {
  return METRIC_KEYS.some(
    (k) => criteria.enabledMetrics[k] && metricQualifies(row.lastN[k], criteria.threshold),
  );
}

/** Whether the criteria are valid enough to display any data at all. */
export function criteriaAreActive(criteria: Partial<ScanCriteria> | null): boolean {
  if (!criteria) return false;
  const { threshold, lastN } = criteria;
  if (threshold === undefined || threshold === null || Number.isNaN(threshold)) return false;
  if (lastN === undefined || lastN === null || Number.isNaN(lastN)) return false;
  if (threshold < 0 || threshold > 100) return false;
  if (lastN < 1) return false;
  return true;
}

