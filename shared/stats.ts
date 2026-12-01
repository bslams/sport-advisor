import {
  MatchResult,
  MatchOutcome,
  MetricKey,
  CombinedMetricKey,
  MetricStat,
  METRIC_KEYS,
  ScanCriteria,
  TeamStatRow,
} from './types.js';

/**
 * Below this many real matches, a metric's percentage is displayed with a
 * "thin data" annotation so users can judge confidence themselves (e.g. some
 * sources like TheSportsDB's free tier, used for MLS and other leagues, can
 * return as few as 1 real match of history). This is purely informational —
 * it does NOT block a stat from qualifying, since early in a new season
 * every team legitimately has few real matches played yet.
 */
export const MIN_RELIABLE_SAMPLE = 5;

/**
 * Default "no data" stat for a metric that doesn't exist on a row's
 * lastN/season object — this happens when a payload was cached by an older
 * build that predates a newly-added MetricKey (e.g. right after deploying a
 * new scan condition, before the next daily refresh rebuilds the cache).
 * Without this, reading row.lastN[newKey] would be `undefined` and crash any
 * code that reads `.percent` off it.
 */
export const EMPTY_METRIC_STAT: MetricStat = {
  percent: null,
  sampleSize: 0,
  impliedPercent: null,
  beatsMarket: false,
  history: [],
  latest5: [],
};

/** Safely reads a metric stat off a row's lastN/season map, tolerating stale
 * cached payloads (from before this metric existed) by returning a "no data"
 * stat instead of throwing. Use this instead of `row.lastN[key]` directly. */
export function getMetricStat(
  statsByMetric: Partial<Record<MetricKey, MetricStat>> | undefined,
  key: MetricKey,
): MetricStat {
  return statsByMetric?.[key] ?? EMPTY_METRIC_STAT;
}

/** Returns the stat window selected by the screen criteria. Blank N means the
 * complete current-season history; a numeric N uses the latest N matches. */
export function getCriteriaMetricStat(
  row: TeamStatRow,
  key: MetricKey,
  criteria: Pick<ScanCriteria, 'lastN'>,
): MetricStat {
  const seasonStat = getMetricStat(row.season, key);
  const cachedLastNStat = getMetricStat(row.lastN, key);
  const seasonHasData = seasonStat.history.some((match) => match.hit !== null);
  const sourceStat = seasonHasData ? seasonStat : cachedLastNStat;
  if (!Number.isFinite(criteria.lastN)) return sourceStat;

  return aggregateMetric(
    sourceStat.history.slice(0, criteria.lastN),
    sourceStat.impliedPercent,
  );
}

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

/**
 * Overall Win/Draw/Loss outcome of one match from a team's perspective, based
 * on full-time goals.
 */
export function outcomeFor(teamGoals: number, opponentGoals: number): MatchOutcome {
  if (teamGoals > opponentGoals) return 'W';
  if (teamGoals < opponentGoals) return 'L';
  return 'D';
}

/** Recent-form strength for sorting: Win = 3, Draw = 1, Loss = 0. */
export function formPoints(form: MatchOutcome[]): number {
  return form.reduce((sum, o) => sum + (o === 'W' ? 3 : o === 'D' ? 1 : 0), 0);
}

/** Default enabled metrics — all on. */
export function defaultEnabledMetrics(): Record<MetricKey, boolean> {
  return METRIC_KEYS.reduce(
    (acc, k) => ({ ...acc, [k]: true }),
    {} as Record<MetricKey, boolean>,
  );
}

export function defaultEnabledCombinedMetrics(): Record<CombinedMetricKey, boolean> {
  return {
    scoreBothH: true,
    noScoreBothH: true,
    cleanSheetBothH: true,
    noCleanSheetBothH: true,
  };
}

/** Used when QUALIFY_THRESHOLD is unset or invalid. */
export const FALLBACK_QUALIFY_THRESHOLD = 90;

// Injected into the browser bundle by vite.config.ts (`define`). Undefined in
// Node (API, cron, email, social), which reads process.env instead.
declare const __QUALIFY_THRESHOLD__: string | undefined;

/**
 * Qualify threshold % shared by the web app (initial value), daily email and
 * social posts. Configure with the QUALIFY_THRESHOLD env var (1–100).
 */
function readQualifyThreshold(): number {
  const raw =
    typeof __QUALIFY_THRESHOLD__ !== 'undefined'
      ? __QUALIFY_THRESHOLD__
      : (globalThis as { process?: { env?: Record<string, string | undefined> } })
          .process?.env?.QUALIFY_THRESHOLD;
  if (raw === undefined || raw.trim() === '') return FALLBACK_QUALIFY_THRESHOLD;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 100) {
    console.warn(
      `[config] Ignoring invalid QUALIFY_THRESHOLD="${raw}" (expected 1-100); using ${FALLBACK_QUALIFY_THRESHOLD}.`,
    );
    return FALLBACK_QUALIFY_THRESHOLD;
  }
  return value;
}

export const DEFAULT_CRITERIA: ScanCriteria = {
  threshold: readQualifyThreshold(),
  lastN: 10,
  minMatchesPlayed: 3,
  enabledMetrics: defaultEnabledMetrics(),
  enabledCombinedMetrics: defaultEnabledCombinedMetrics(),
};

/**
 * A metric "qualifies" when it has data, its percent >= threshold, AND (when
 * odds exist) it beats the bookmaker implied probability. When no odds are
 * available we fall back to the raw threshold check only.
 *
 * `minSampleSize` (default 1) can optionally require a minimum number of real
 * matches before qualifying — kept low by default since early in a new season
 * every team legitimately has few real matches played yet.
 */
export function metricQualifies(
  stat: MetricStat,
  threshold: number,
  minSampleSize = 1,
): boolean {
  if (stat.percent === null) return false;
  if (stat.sampleSize < minSampleSize) return false;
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
  if (
    Number.isFinite(criteria.minMatchesPlayed) &&
    row.seasonMatchesPlayed < criteria.minMatchesPlayed
  ) {
    return false;
  }

  const baseQualifies = METRIC_KEYS.some(
    (k) =>
      criteria.enabledMetrics[k] &&
      metricQualifies(getCriteriaMetricStat(row, k, criteria), criteria.threshold),
  );
  if (baseQualifies) return true;

  const combined: Array<[CombinedMetricKey, MetricKey, MetricKey]> = [
    ['scoreBothH', 'score1H', 'score2H'],
    ['noScoreBothH', 'noScore1H', 'noScore2H'],
    ['cleanSheetBothH', 'cleanSheet1H', 'cleanSheet2H'],
    ['noCleanSheetBothH', 'noCleanSheet1H', 'noCleanSheet2H'],
  ];
  return combined.some(([key, firstKey, secondKey]) => {
    if (!criteria.enabledCombinedMetrics[key]) return false;
    const first = getCriteriaMetricStat(row, firstKey, criteria);
    const second = getCriteriaMetricStat(row, secondKey, criteria);
    const secondByFixture = new Map(second.history.map((match) => [match.fixtureId, match]));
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
    return metricQualifies(aggregateMetric(history, first.impliedPercent), criteria.threshold);
  });
}

/** The list of metric keys a team row qualifies/is recommended for (the same
 * set the "Recommend" column displays), used both there and for finding
 * head-to-head matches where two opposing teams share a recommendation. */
export function recommendedMetrics(row: TeamStatRow, criteria: ScanCriteria): MetricKey[] {
  return METRIC_KEYS.filter(
    (k) =>
      criteria.enabledMetrics[k] &&
      metricQualifies(getCriteriaMetricStat(row, k, criteria), criteria.threshold),
  );
}

/**
 * Whether an ISO fixture date is in the future (relative to `now`) and starts
 * within the next `days` days (default 7 — matches the header text and the
 * backend's own "next 7 days" fetch window in dataService/theSportsDb/
 * footballData). Uses a plain duration (now → now + days*24h) rather than
 * local calendar-day boundaries, so it lines up exactly with the backend's
 * window regardless of the viewer's timezone (a calendar-day version could
 * clip matches scheduled late at night US time, which land the next morning
 * in timezones like Asia/Bangkok).
 */
export function isFixtureUpcomingWithinDays(
  fixtureIso: string | undefined,
  days = 7,
  now: Date = new Date(),
): boolean {
  if (!fixtureIso) return false;
  const fixtureDate = new Date(fixtureIso);
  if (Number.isNaN(fixtureDate.getTime())) return false;

  // Must not have already kicked off.
  if (fixtureDate.getTime() < now.getTime()) return false;

  const windowEndMs = now.getTime() + days * 24 * 60 * 60 * 1000;
  return fixtureDate.getTime() <= windowEndMs;
}

/**
 * Whether an ISO fixture date falls within the next `days` CALENDAR days —
 * i.e. `days = 2` means "today and tomorrow" (the viewer's local calendar
 * dates), not a rolling 48-hour duration from the current time of day. This
 * is what the screen's "Upcoming within (days)" filter uses, since users
 * think in calendar days ("today & tomorrow"), not exact hour windows.
 * Matches (already kicked off today) are still excluded, same as before.
 */
export function isFixtureUpcomingWithinCalendarDays(
  fixtureIso: string | undefined,
  days: number,
  now: Date = new Date(),
  timeZone?: string,
): boolean {
  if (!fixtureIso) return false;
  const fixtureDate = new Date(fixtureIso);
  if (Number.isNaN(fixtureDate.getTime())) return false;

  // Must not have already kicked off.
  if (fixtureDate.getTime() < now.getTime()) return false;

  return isFixtureWithinCalendarDays(fixtureIso, days, now, timeZone);
}

/**
 * Whether a fixture falls on one of the selected calendar days, regardless of
 * whether it has already kicked off.
 */
export function isFixtureWithinCalendarDays(
  fixtureIso: string | undefined,
  days: number,
  from: Date = new Date(),
  timeZone?: string,
): boolean {
  if (!fixtureIso) return false;
  const fixtureDate = new Date(fixtureIso);
  if (Number.isNaN(fixtureDate.getTime())) return false;

  if (timeZone) {
    const dateParts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(from);
    const part = (type: string) =>
      dateParts.find((item) => item.type === type)?.value ?? '';
    const startDate = new Date(
      Date.UTC(Number(part('year')), Number(part('month')) - 1, Number(part('day'))),
    );
    const endExclusive = new Date(startDate);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + days);
    const fixtureDateParts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(fixtureDate);
    const fixturePart = (type: string) =>
      fixtureDateParts.find((item) => item.type === type)?.value ?? '';
    const fixtureDay = Date.UTC(
      Number(fixturePart('year')),
      Number(fixturePart('month')) - 1,
      Number(fixturePart('day')),
    );
    return fixtureDay < endExclusive.getTime();
  }

  const startOfToday = new Date(from);
  startOfToday.setHours(0, 0, 0, 0);
  const endExclusive = new Date(startOfToday);
  endExclusive.setDate(endExclusive.getDate() + days); // start of the day AFTER the last included calendar day
  return (
    fixtureDate.getTime() >= startOfToday.getTime() &&
    fixtureDate.getTime() < endExclusive.getTime()
  );
}

/** Whether a team's upcoming fixture or played match falls in the date range. */
export function isTeamWithinCalendarDays(
  row: Pick<TeamStatRow, 'nextFixture' | 'matchLog'>,
  days: number,
  from: Date = new Date(),
): boolean {
  return (
    isFixtureWithinCalendarDays(row.nextFixture?.date, days, from) ||
    (row.matchLog ?? []).some((match) =>
      isFixtureWithinCalendarDays(match.date, days, from),
    )
  );
}

/** Whether a fixture falls anywhere on the selected local calendar day. */
export function isFixtureOnCalendarDay(
  fixtureIso: string | undefined,
  day: Date,
): boolean {
  if (!fixtureIso) return false;
  const fixtureDate = new Date(fixtureIso);
  if (Number.isNaN(fixtureDate.getTime())) return false;

  const startOfDay = new Date(day);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(startOfDay);
  endOfDay.setDate(endOfDay.getDate() + 1);
  return (
    fixtureDate.getTime() >= startOfDay.getTime() &&
    fixtureDate.getTime() < endOfDay.getTime()
  );
}

/** Whether the criteria are valid enough to display any data at all. */
export function criteriaAreActive(criteria: Partial<ScanCriteria> | null): boolean {
  if (!criteria) return false;
  const { threshold, lastN } = criteria;
  if (threshold === undefined || threshold === null || Number.isNaN(threshold)) return false;
  if (threshold < 0 || threshold > 100) return false;
  if (
    lastN !== undefined &&
    lastN !== null &&
    !Number.isNaN(lastN) &&
    lastN < 1
  ) {
    return false;
  }
  return true;
}
