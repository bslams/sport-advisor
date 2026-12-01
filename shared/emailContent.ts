import {
  countryFlagCode,
  formatRound,
  formatTeamWithRank,
  LEAGUES,
  leagueById,
  matchBelongsToLeaguePhase,
} from './leagues.js';
import {
  aggregateMetric,
  DEFAULT_CRITERIA,
  defaultEnabledMetrics,
  defaultEnabledCombinedMetrics,
  getCriteriaMetricStat,
  getMetricStat,
  isFixtureUpcomingWithinCalendarDays,
  metricQualifies,
  recommendedMetrics,
  rowQualifies,
} from './stats.js';
import {
  MatchOutcome,
  MetricKey,
  METRIC_KEYS,
  METRIC_LABELS,
  HEAD_TO_HEAD_DIRECTIONAL_PAIRS,
  ScanCriteria,
  ScanPayload,
  TeamStatRow,
} from './types.js';

const DEFAULT_EMAIL_DAYS_AHEAD = 2;
const EMAIL_CRITERIA: ScanCriteria = {
  threshold: DEFAULT_CRITERIA.threshold, // from QUALIFY_THRESHOLD
  lastN: 10,
  minMatchesPlayed: 3,
  enabledMetrics: defaultEnabledMetrics(),
  enabledCombinedMetrics: defaultEnabledCombinedMetrics(),
};

type EmailScope = 'latest' | 'season';

export interface EmailWindow {
  upcomingFrom?: Date;
  daysAhead?: number;
}

function normalizeEmailWindow(window: EmailWindow = {}, fallbackFrom = new Date()) {
  const upcomingFrom =
    window.upcomingFrom && !Number.isNaN(window.upcomingFrom.getTime())
      ? window.upcomingFrom
      : fallbackFrom;
  const daysAhead =
    Number.isFinite(window.daysAhead) && window.daysAhead! > 0
      ? Math.min(window.daysAhead!, 7)
      : DEFAULT_EMAIL_DAYS_AHEAD;
  return { upcomingFrom, daysAhead };
}

interface MetricRecommendation {
  key: DisplayMetricKey;
  percent: number;
  sampleSize: number;
  comparison?: {
    latestPercent: number | null;
    seasonPercent: number | null;
  };
}

type CombinedMetricKey =
  | 'scoreBothH'
  | 'noScoreBothH'
  | 'cleanSheetBothH'
  | 'noCleanSheetBothH';
type HalfComparisonKey = 'score1HOver2H' | 'score2HOver1H';
type DisplayMetricKey = MetricKey | CombinedMetricKey | HalfComparisonKey;

const COMBINED_METRIC_KEYS: CombinedMetricKey[] = [
  'scoreBothH',
  'noScoreBothH',
  'cleanSheetBothH',
  'noCleanSheetBothH',
];
const HALF_COMPARISON_KEYS: HalfComparisonKey[] = [
  'score1HOver2H',
  'score2HOver1H',
];

const COMBINED_METRIC_LABELS: Record<CombinedMetricKey, string> = {
  scoreBothH: 'Score both halves',
  noScoreBothH: 'No score both halves',
  cleanSheetBothH: 'Clean sheet both halves',
  noCleanSheetBothH: 'No clean sheet both halves',
};
const HALF_COMPARISON_LABELS: Record<HalfComparisonKey, string> = {
  score1HOver2H: 'Score in 1st-half over than 2nd',
  score2HOver1H: 'Score in 2nd-half over than 1st',
};

interface HeadToHeadPair {
  home: TeamStatRow;
  away: TeamStatRow;
  matched: string[];
  h2h: {
    date: string;
    homeTeam: string;
    awayTeam: string;
    homeGoals: number;
    awayGoals: number;
  }[];
}

function seasonCriteria(): ScanCriteria {
  return { ...EMAIL_CRITERIA, lastN: NaN };
}

function rowsForCriteria(
  payload: ScanPayload,
  criteria: ScanCriteria,
  now: Date,
  daysAhead: number,
): TeamStatRow[] {
  return payload.rows.filter(
    (row) =>
      isFixtureUpcomingWithinCalendarDays(
        row.nextFixture?.date,
        daysAhead,
        now,
        'Asia/Bangkok',
      ) && rowQualifies(row, criteria),
  );
}

/** Source rows used by the screen's full-season head-to-head table. */
function rowsForSeasonHeadToHead(
  payload: ScanPayload,
  criteria: ScanCriteria,
  now: Date,
  daysAhead: number,
): TeamStatRow[] {
  return payload.rows.filter(
    (row) =>
      isFixtureUpcomingWithinCalendarDays(
        row.nextFixture?.date,
        daysAhead,
        now,
        'Asia/Bangkok',
      ) &&
      (!Number.isFinite(criteria.minMatchesPlayed) ||
        row.seasonMatchesPlayed >= criteria.minMatchesPlayed),
  );
}

/** Rows matching the same latest-10 criteria as the screen. */
export function selectHighlights(
  payload: ScanPayload,
  now: Date = new Date(),
  window: EmailWindow = {},
): TeamStatRow[] {
  const normalized = normalizeEmailWindow(window, now);
  return rowsForCriteria(
    payload,
    EMAIL_CRITERIA,
    normalized.upcomingFrom,
    normalized.daysAhead,
  );
}

function displayMetricStat(
  row: TeamStatRow,
  key: DisplayMetricKey,
  criteria: ScanCriteria,
) {
  if (
    !COMBINED_METRIC_KEYS.includes(key as CombinedMetricKey) &&
    !HALF_COMPARISON_KEYS.includes(key as HalfComparisonKey)
  ) {
    return getCriteriaMetricStat(row, key as MetricKey, criteria);
  }
  if (HALF_COMPARISON_KEYS.includes(key as HalfComparisonKey)) {
    const source = getCriteriaMetricStat(row, 'score1H', criteria);
    const history = source.history.map((match) => ({
      ...match,
      hit:
        match.teamFirstHalfGoals == null || match.teamSecondHalfGoals == null
          ? null
          : key === 'score1HOver2H'
            ? match.teamFirstHalfGoals > match.teamSecondHalfGoals
            : match.teamSecondHalfGoals > match.teamFirstHalfGoals,
    }));
    return aggregateMetric(history, null);
  }

  const sourceKeys: Record<CombinedMetricKey, [MetricKey, MetricKey]> = {
    scoreBothH: ['score1H', 'score2H'],
    noScoreBothH: ['noScore1H', 'noScore2H'],
    cleanSheetBothH: ['cleanSheet1H', 'cleanSheet2H'],
    noCleanSheetBothH: ['noCleanSheet1H', 'noCleanSheet2H'],
  };
  const [firstKey, secondKey] = sourceKeys[key as CombinedMetricKey];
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

/** "No clean sheet ..." metrics are only shown alongside other qualifying metrics. */
const NO_CLEAN_SHEET_KEYS: DisplayMetricKey[] = [
  'noCleanSheet1H',
  'noCleanSheet2H',
  'noCleanSheetFT',
  'noCleanSheetBothH',
];

function isNoCleanSheetKey(key: DisplayMetricKey): boolean {
  return NO_CLEAN_SHEET_KEYS.includes(key);
}

function isNoCleanSheetLabel(label: string): boolean {
  const metricLabel = label.replace(/ \((home|away)\)$/, '');
  return NO_CLEAN_SHEET_KEYS.some((key) => displayMetricLabel(key) === metricLabel);
}

function displayMetricLabel(key: DisplayMetricKey): string {
  if (COMBINED_METRIC_KEYS.includes(key as CombinedMetricKey)) {
    return COMBINED_METRIC_LABELS[key as CombinedMetricKey];
  }
  if (HALF_COMPARISON_KEYS.includes(key as HalfComparisonKey)) {
    return HALF_COMPARISON_LABELS[key as HalfComparisonKey];
  }
  return METRIC_LABELS[key as MetricKey];
}

function headToHeadDirectionalLabels(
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

/** Mirrors the screen's Recommend column, including combined-half metrics. */
function displayRecommendations(
  row: TeamStatRow,
  criteria: ScanCriteria,
): MetricRecommendation[] {
  const base = recommendedMetrics(row, criteria).map((key) => {
    const stat = getCriteriaMetricStat(row, key, criteria);
    return {
      key,
      percent: stat.percent as number,
      sampleSize: stat.sampleSize,
    };
  });
  const halfComparisons = HALF_COMPARISON_KEYS.filter((key) =>
    metricQualifies(displayMetricStat(row, key, criteria), criteria.threshold),
  ).map((key) => {
    const stat = displayMetricStat(row, key, criteria);
    return {
      key,
      percent: stat.percent as number,
      sampleSize: stat.sampleSize,
    };
  });
  const combined = COMBINED_METRIC_KEYS.filter((key) =>
    metricQualifies(displayMetricStat(row, key, criteria), criteria.threshold),
  ).map((key) => {
    const stat = displayMetricStat(row, key, criteria);
    return {
      key,
      percent: stat.percent as number,
      sampleSize: stat.sampleSize,
    };
  });
  return [...base, ...halfComparisons, ...combined];
}

function metricComparison(
  row: TeamStatRow,
  key: DisplayMetricKey,
  criteria: ScanCriteria,
): MetricRecommendation['comparison'] {
  const latestStat = displayMetricStat(row, key, criteria);
  const seasonStat =
    COMBINED_METRIC_KEYS.includes(key as CombinedMetricKey) ||
    HALF_COMPARISON_KEYS.includes(key as HalfComparisonKey)
      ? displayMetricStat(row, key, { ...criteria, lastN: NaN })
      : getMetricStat(row.season, key as MetricKey);
  return {
    latestPercent: latestStat.percent,
    seasonPercent: seasonStat.percent,
  };
}

function renderMetricBadges(metrics: MetricRecommendation[]): string {
  return metrics
    .map(
      (metric) => {
        const value = metric.comparison
          ? metric.comparison.latestPercent !== null &&
            metric.comparison.seasonPercent !== null
            ? ` (${metric.comparison.latestPercent}%:${metric.comparison.seasonPercent}%)`
            : ''
          : ` · ${metric.percent}%`;
        return `<span style="display:inline-block;max-width:100%;box-sizing:border-box;background:#064e3b;color:#d1fae5;border:1px solid #34d399;border-radius:999px;padding:2px 6px;margin:2px 4px 2px 0;font-size:11px;line-height:1.25;font-weight:600;white-space:normal;overflow-wrap:anywhere;word-break:break-word">${displayMetricLabel(metric.key)}${value}</span>`;
      },
    )
    .join('');
}

function formBadgesHtml(form: MatchOutcome[] = []): string {
  const ordered = [...form].reverse().slice(0, 5);
  if (ordered.length === 0) {
    return '<span style="color:#94a3b8;font-size:11px">—</span>';
  }

  return ordered
    .map((outcome) => {
      const color =
        outcome === 'W' ? '#22c55e' : outcome === 'L' ? '#ef4444' : '#94a3b8';
      const title = outcome === 'W' ? 'Win' : outcome === 'L' ? 'Loss' : 'Draw';
      return `<span title="${title}" style="display:inline-block;width:16px;height:16px;line-height:16px;text-align:center;border-radius:4px;background:${color};color:#fff;font-size:9px;font-weight:700;margin-right:2px;vertical-align:middle">${outcome}</span>`;
    })
    .join('');
}

function latestMatchesForRow(row: TeamStatRow) {
  const matches = row.matchLog ?? [];
  const currentSeason = matches.reduce(
    (latest, match) => Math.max(latest, match.season),
    Number.NEGATIVE_INFINITY,
  );

  return matches
    .filter((match) => match.season === currentSeason)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .slice(0, 5);
}

function latestMatchesHtml(row: TeamStatRow): string {
  const matches = latestMatchesForRow(row);
  if (matches.length === 0) return '<span style="color:#94a3b8">—</span>';

  return matches
    .map((match) => {
      const teamIsHome = match.homeTeam === row.teamName;
      const teamGoals = teamIsHome ? match.homeGoals : match.awayGoals;
      const opponentGoals = teamIsHome ? match.awayGoals : match.homeGoals;
      const color =
        teamGoals > opponentGoals
          ? '#4ade80'
          : teamGoals < opponentGoals
            ? '#f87171'
            : '#94a3b8';
      const when = new Date(match.date).toLocaleDateString('en-GB', {
        timeZone: 'Asia/Bangkok',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      return `<div style="font-size:12px;color:${color}"><span style="color:#94a3b8;font-style:italic">${when}</span> — ${match.homeTeam} <strong>${match.homeGoals}:${match.awayGoals}</strong> ${match.awayTeam}</div>`;
    })
    .join('');
}

function teamRecordCounts(row: TeamStatRow): Record<MatchOutcome, number> {
  const matches = row.matchLog ?? [];
  const season = matches.reduce(
    (latest, match) => Math.max(latest, match.season),
    Number.NEGATIVE_INFINITY,
  );
  const counts: Record<MatchOutcome, number> = { W: 0, D: 0, L: 0 };
  for (const match of matches) {
    if (match.season !== season) continue;
    const teamIsHome = match.homeTeam === row.teamName;
    const teamGoals = teamIsHome ? match.homeGoals : match.awayGoals;
    const opponentGoals = teamIsHome ? match.awayGoals : match.homeGoals;
    if (teamGoals > opponentGoals) counts.W += 1;
    else if (teamGoals < opponentGoals) counts.L += 1;
    else counts.D += 1;
  }
  return counts;
}

function teamRecordCountsHtml(row: TeamStatRow): string {
  const counts = teamRecordCounts(row);
  const max = Math.max(counts.W, counts.D, counts.L);
  const weight = (count: number) => (count === max ? 700 : 400);
  return `<span style="font-size:11px;white-space:nowrap"><span style="color:#4ade80;font-weight:${weight(counts.W)}">W:${counts.W}</span> <span style="color:#94a3b8;font-weight:${weight(counts.D)}">D:${counts.D}</span> <span style="color:#f87171;font-weight:${weight(counts.L)}">L:${counts.L}</span></span>`;
}

function teamCell(row: TeamStatRow): string {
  const venue = row.nextFixture
    ? ` <span style="font-size:11px;color:#cbd5e1;font-weight:500">(${row.nextFixture.home ? 'home' : 'away'})</span>`
    : '';
  return `${formatTeamWithRank(row.teamName, row.teamRank)}${venue}<br />${teamRecordCountsHtml(
    row,
  )}<br />${formBadgesHtml(row.form)}<br /><span style="color:#94a3b8;font-weight:400;font-size:11px">(${leagueCell(
    row,
  )})</span>`;
}

function normalizedTeamName(name: string): string {
  return name.normalize('NFKD').toLowerCase();
}

function opponentRowForFixture(
  row: TeamStatRow,
  fixtureRows: TeamStatRow[] | undefined,
  allRows: TeamStatRow[],
): TeamStatRow | undefined {
  const opponentName = row.nextFixture?.opponent;
  if (!opponentName) return undefined;
  const normalizedOpponent = normalizedTeamName(opponentName);
  const sameFixtureOpponent = fixtureRows?.find(
    (candidate) =>
      candidate.teamId !== row.teamId &&
      normalizedTeamName(candidate.teamName) === normalizedOpponent,
  );
  if (sameFixtureOpponent) return sameFixtureOpponent;

  const sameLeague = allRows.filter(
    (c) => c.leagueId === row.leagueId && c.teamId !== row.teamId,
  );
  const fixture = row.nextFixture!;
  const ownName = normalizedTeamName(row.teamName);
  return (
    sameLeague.find((c) => c.nextFixture?.fixtureId === fixture.fixtureId) ??
    sameLeague.find((c) => normalizedTeamName(c.teamName) === normalizedOpponent) ??
    sameLeague.find(
      (c) =>
        c.nextFixture?.date.slice(0, 10) === fixture.date.slice(0, 10) &&
        c.nextFixture.home !== fixture.home &&
        normalizedTeamName(c.nextFixture.opponent) === ownName,
    ) ??
    sameLeague.find((c) => {
      const a = normalizedTeamName(c.teamName);
      return a.length >= 4 && normalizedOpponent.length >= 4 &&
        (a.includes(normalizedOpponent) || normalizedOpponent.includes(a));
    })
  );
}

function leagueCell(row: TeamStatRow): string {
  const flagCode = countryFlagCode(leagueById(row.leagueId)?.country ?? '');
  return `${row.leagueName}${
    flagCode
      ? ` <img src="https://flagcdn.com/16x12/${flagCode}.png" alt="" style="width:16px;height:12px;vertical-align:middle;border-radius:2px;box-shadow:0 0 0 1px rgba(15,23,42,0.08)" />`
      : ''
  }`;
}

function fixtureLabel(row: TeamStatRow, opponentRow?: TeamStatRow): string {
  const fixture = row.nextFixture!;
  const when = new Date(fixture.date).toLocaleString('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  const round = formatRound(fixture.round);
  const roundHtml = round
    ? `<br /><span style="color:#94a3b8">round: ${round}</span>`
    : '';
  const opponentRecord = opponentRow
    ? `<br />${teamRecordCountsHtml(opponentRow)}<br />${formBadgesHtml(
        opponentRow.form,
      )}`
    : '';
  return `vs ${formatTeamWithRank(fixture.opponent, fixture.opponentRank)}${opponentRecord}<br /><span style="color:#cbd5e1">${when}</span>${roundHtml}`;
}

function headToHeadFixtureLabel(pair: HeadToHeadPair): string {
  const fixture = pair.home.nextFixture!;
  const when = new Date(fixture.date).toLocaleString('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  const round = formatRound(fixture.round);
  const roundHtml = round
    ? `<br /><span style="color:#94a3b8">round: ${round}</span>`
    : '';
  const formHtml = `
    <div style="margin-top:6px;padding-top:5px;border-top:1px solid #334155;font-size:10px;color:#cbd5e1">
      <span style="display:inline-block;margin-right:10px;white-space:nowrap">
        <span style="font-weight:700">Home</span> ${formBadgesHtml(pair.home.form)}
      </span>
      <span style="display:inline-block;white-space:nowrap">
        <span style="font-weight:700">Away</span> ${formBadgesHtml(pair.away.form)}
      </span>
    </div>`;
  return `${formatTeamWithRank(pair.home.teamName, pair.home.teamRank)} (Home)<br />${teamRecordCountsHtml(pair.home)}<br />vs ${formatTeamWithRank(
    pair.away.teamName,
    pair.away.teamRank,
  )} (Away)<br />${teamRecordCountsHtml(pair.away)}<br /><span style="color:#cbd5e1">${when}</span>${roundHtml}${formHtml}`;
}

function headToHeadRecommendationLabel(
  label: string,
  pair: HeadToHeadPair,
): string {
  const directionalMatch = label.match(/^(.*) \((home|away)\)$/);
  const metricLabel = directionalMatch?.[1] ?? label;
  const metricKey = [
    ...METRIC_KEYS,
    ...COMBINED_METRIC_KEYS,
    ...HALF_COMPARISON_KEYS,
  ].find((key) => displayMetricLabel(key) === metricLabel);
  if (!metricKey) return label;

  const formatPercent = (percent: number | null) =>
    percent === null ? '—' : `${percent}%`;
  const formatTeamPercent = (team: TeamStatRow) => {
    const latest = displayMetricStat(team, metricKey, EMAIL_CRITERIA).percent;
    const season = displayMetricStat(team, metricKey, {
      ...EMAIL_CRITERIA,
      lastN: NaN,
    }).percent;
    return `${formatPercent(latest)}: ${formatPercent(season)}`;
  };
  const gray = 'color:#64748b;font-weight:400';
  if (directionalMatch) {
    const team = directionalMatch[2] === 'home' ? pair.home : pair.away;
    return `${label} <span style="${gray}">(${formatTeamPercent(
      team,
    )})</span>`;
  }
  return `${label} <span style="${gray}">(H:${formatTeamPercent(
    pair.home,
  )}/A:${formatTeamPercent(pair.away)})</span>`;
}

function groupedHeadToHeadRecommendations(pair: HeadToHeadPair) {
  const shared = pair.matched.filter(
    (label) => !label.endsWith(' (home)') && !label.endsWith(' (away)'),
  );
  const home = pair.matched.filter(
    (label) =>
      label.endsWith(' (home)') && !shared.includes(label.replace(' (home)', '')),
  );
  const away = pair.matched.filter(
    (label) =>
      label.endsWith(' (away)') && !shared.includes(label.replace(' (away)', '')),
  );
  return { shared, home, away };
}

function fixtureSortValue(row: TeamStatRow) {
  const fixture = row.nextFixture;
  return {
    date: fixture?.date ? new Date(fixture.date).getTime() : Number.MAX_SAFE_INTEGER,
    fixtureId: fixture?.fixtureId ?? Number.MAX_SAFE_INTEGER,
    homeOrder: fixture?.home ? 0 : 1,
    teamName: row.teamName,
  };
}

function headToHeadPairs(
  sourceRows: TeamStatRow[],
  criteria: ScanCriteria,
  scope: EmailScope,
): HeadToHeadPair[] {
  const byFixture = new Map<number, TeamStatRow[]>();
  for (const row of sourceRows) {
    const fixtureId = row.nextFixture?.fixtureId;
    if (fixtureId === undefined) continue;
    const list = byFixture.get(fixtureId) ?? [];
    list.push(row);
    byFixture.set(fixtureId, list);
  }

  const pairs: HeadToHeadPair[] = [];
  for (const teamRows of byFixture.values()) {
    // Match the screen: only a fixture represented by exactly both teams.
    if (teamRows.length !== 2) continue;
    const [a, b] = teamRows;
    const home = a.nextFixture?.home ? a : b;
    const away = home === a ? b : a;
    const scopedCriteria =
      scope === 'season' ? { ...criteria, lastN: NaN } : criteria;
    const recommendationMetrics = (row: TeamStatRow): DisplayMetricKey[] => [
      ...METRIC_KEYS.filter(
        (key) =>
          criteria.enabledMetrics[key] &&
          metricQualifies(
            displayMetricStat(row, key, scopedCriteria),
            criteria.threshold,
          ),
      ),
      ...COMBINED_METRIC_KEYS.filter(
        (key) =>
          metricQualifies(
            displayMetricStat(row, key, scopedCriteria),
            criteria.threshold,
          ),
      ),
      ...HALF_COMPARISON_KEYS.filter((key) =>
        metricQualifies(
          displayMetricStat(row, key, scopedCriteria),
          criteria.threshold,
        ),
      ),
    ];
    const recA = recommendationMetrics(a);
    const recB = recommendationMetrics(b);
    const homeRecs = recommendationMetrics(home);
    const awayRecs = recommendationMetrics(away);
    const qualifiesFor = (row: TeamStatRow, key: DisplayMetricKey) => {
      if (
        key in criteria.enabledMetrics &&
        !criteria.enabledMetrics[key as MetricKey]
      ) {
        return false;
      }
      if (
        key in criteria.enabledCombinedMetrics &&
        !criteria.enabledCombinedMetrics[key as CombinedMetricKey]
      ) {
        return false;
      }
      return metricQualifies(
        displayMetricStat(row, key, scopedCriteria),
        criteria.threshold,
      );
    };
    const specialMatches = new Set<string>();
    let hasDirectionalMatch = false;

    const directionalLabels = headToHeadDirectionalLabels(
      home,
      away,
      scopedCriteria,
    );
    if (directionalLabels.length > 0) {
      hasDirectionalMatch = true;
      for (const label of directionalLabels) {
        specialMatches.add(label);
      }
    }
    const addDirectionalFallback = (
      metric: DisplayMetricKey,
      buddyMetric: DisplayMetricKey,
    ) => {
      const hasOtherRecommendation = (recommendations: DisplayMetricKey[]) =>
        recommendations.some(
          (candidate) => candidate !== metric && candidate !== buddyMetric,
        );
      if (qualifiesFor(home, metric) && hasOtherRecommendation(awayRecs)) {
        specialMatches.add(`${displayMetricLabel(metric)} (home)`);
      }
      if (qualifiesFor(away, metric) && hasOtherRecommendation(homeRecs)) {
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

    for (const metric of ['cleanSheet1H', 'cleanSheet2H', 'cleanSheetFT'] as const) {
      if (qualifiesFor(home, metric) && awayRecs.length > 0) {
        specialMatches.add(`${displayMetricLabel(metric)} (home)`);
      }
      if (qualifiesFor(away, metric) && homeRecs.length > 0) {
        specialMatches.add(`${displayMetricLabel(metric)} (away)`);
      }
    }

    const matched = Array.from(
      new Set([
        ...[...METRIC_KEYS, ...COMBINED_METRIC_KEYS, ...HALF_COMPARISON_KEYS]
          .filter((key) => recA.includes(key) && recB.includes(key))
          .map((key) => displayMetricLabel(key)),
        ...specialMatches,
      ]),
    ).sort((x, y) => {
      const order = (label: string) =>
        label.endsWith(' (home)') ? 1 : label.endsWith(' (away)') ? 2 : 0;
      return order(x) - order(y);
    });
    const sharedMetricLabels = [
      ...METRIC_KEYS,
      ...COMBINED_METRIC_KEYS,
      ...HALF_COMPARISON_KEYS,
    ].filter((key) => recA.includes(key) && recB.includes(key));
    if (sharedMetricLabels.length === 0 && !hasDirectionalMatch) continue;
    if (matched.length === 0) continue;
    // Skip fixtures whose only qualifying labels (shared/home/away) are "No clean sheet ...".
    if (matched.every(isNoCleanSheetLabel)) continue;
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
      .sort((x, y) => new Date(y.date).getTime() - new Date(x.date).getTime())
      .slice(0, 5)
      .map((match) => ({
        date: match.date,
        homeTeam: match.homeTeam,
        awayTeam: match.awayTeam,
        homeGoals: match.homeGoals,
        awayGoals: match.awayGoals,
      }));

    pairs.push({ home, away, matched, h2h });
  }

  return pairs.sort((a, b) => {
    const aKey = fixtureSortValue(a.home);
    const bKey = fixtureSortValue(b.home);
    if (aKey.date !== bKey.date) return aKey.date - bKey.date;
    if (aKey.fixtureId !== bKey.fixtureId) return aKey.fixtureId - bKey.fixtureId;
    if (aKey.homeOrder !== bKey.homeOrder) return aKey.homeOrder - bKey.homeOrder;
    return aKey.teamName.localeCompare(bKey.teamName);
  });
}

function previousMeetingsForRow(row: TeamStatRow) {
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
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5)
    .map((match) => ({
      date: match.date,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      homeGoals: match.homeGoals,
      awayGoals: match.awayGoals,
    }));
}

function previousMeetingsHtml(
  meetings: ReturnType<typeof previousMeetingsForRow>,
  teamName?: string,
): string {
  if (meetings.length === 0) return '<span style="color:#94a3b8">—</span>';
  return meetings
    .map((match) => {
      const when = new Date(match.date).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      const teamWon =
        teamName === match.homeTeam
          ? match.homeGoals > match.awayGoals
          : teamName === match.awayTeam
            ? match.awayGoals > match.homeGoals
            : false;
      const teamLost =
        teamName === match.homeTeam
          ? match.homeGoals < match.awayGoals
          : teamName === match.awayTeam
            ? match.awayGoals < match.homeGoals
            : false;
      const lineColor = teamName
        ? teamWon
          ? '#4ade80'
          : teamLost
            ? '#f87171'
            : '#94a3b8'
        : '#94a3b8';
      const homeColor = teamName
        ? lineColor
        : match.homeGoals > match.awayGoals
          ? '#4ade80'
          : match.homeGoals < match.awayGoals
            ? '#f87171'
            : '#94a3b8';
      const awayColor = teamName
        ? lineColor
        : match.awayGoals > match.homeGoals
          ? '#4ade80'
          : match.awayGoals < match.homeGoals
            ? '#f87171'
            : '#94a3b8';
      const dateColor = teamName ? '#94a3b8' : lineColor;
      return `<div style="font-size:12px;color:${lineColor}"><span style="color:${dateColor};font-style:italic">${when}</span> — <span style="color:${homeColor}">${match.homeTeam}</span> <strong>${match.homeGoals}:${match.awayGoals}</strong> <span style="color:${awayColor}">${match.awayTeam}</span></div>`;
    })
    .join('');
}

function headToHeadSection(
  title: string,
  sourceRows: TeamStatRow[],
  criteria: ScanCriteria,
  scope: EmailScope,
): string {
  const pairs = headToHeadPairs(sourceRows, criteria, scope);
  const rowsHtml = pairs
    .map((pair, index) => {
      const bg = index % 2 === 0 ? '#111827' : '#1e293b';
      const h2hHtml = previousMeetingsHtml(pair.h2h);

      const grouped = groupedHeadToHeadRecommendations(pair);
      const recommendationBlocks = [
        { title: 'Shared by both teams', items: grouped.shared },
        { title: 'Home', items: grouped.home },
        { title: 'Away', items: grouped.away },
      ]
        .filter((section) => section.items.length > 0)
        .map(
          (section) => `
            <div style="margin-bottom:6px">
              <div style="font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#cbd5e1;margin-bottom:4px">${section.title}</div>
              <div>${section.items
                .map(
                  (key) =>
                    `<span style="display:inline-block;max-width:100%;box-sizing:border-box;background:#064e3b;color:#d1fae5;border:1px solid #34d399;border-radius:999px;padding:2px 6px;margin:2px 4px 2px 0;font-size:11px;line-height:1.25;font-weight:600;white-space:normal;overflow-wrap:anywhere;word-break:break-word">${headToHeadRecommendationLabel(
                      key,
                      pair,
                    )}</span>`,
                )
                .join('')}</div>
            </div>`,
        )
        .join('');

      return `
        <tr style="background:${bg};border-bottom:1px solid #334155">
          <td style="padding:6px;font-weight:600;color:#f8fafc;overflow-wrap:anywhere;word-break:break-word">${leagueCell(
            pair.home,
          )}</td>
          <td style="padding:6px;color:#cbd5e1;overflow-wrap:anywhere;word-break:word-break">${headToHeadFixtureLabel(
            pair,
          )}</td>
          <td style="padding:6px;overflow-wrap:anywhere;word-break:break-word">${recommendationBlocks}</td>
          <td style="padding:6px;overflow-wrap:anywhere;word-break:break-word">${h2hHtml}</td>
        </tr>`;
    })
    .join('');

  return `
    <section style="width:100%;box-sizing:border-box;margin:0 0 20px;padding:12px;background:#0f172a;border:1px solid #334155;border-radius:8px">
      <h2 style="font-size:16px;margin:0 0 8px;color:#a7f3d0;text-align:left">${title}</h2>
      ${
        pairs.length > 0
          ? `<div style="width:100%;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch">
      <table style="border-collapse:collapse;width:100%;max-width:100%;table-layout:fixed;font-size:12px;word-break:break-word;overflow-wrap:anywhere;border:1px solid #334155;border-radius:6px;overflow:hidden">
        <colgroup>
          <col style="width:18%" />
          <col style="width:37%" />
          <col style="width:20%" />
          <col style="width:25%" />
        </colgroup>
        <thead>
          <tr style="text-align:left;color:#a7f3d0;background:#1e293b">
            <th style="padding:6px;border-bottom:2px solid #334155;overflow-wrap:anywhere;word-break:break-word">League</th>
            <th style="padding:6px;border-bottom:2px solid #334155;overflow-wrap:anywhere;word-break:break-word">Next match</th>
            <th style="padding:6px;border-bottom:2px solid #334155;overflow-wrap:anywhere;word-break:break-word">Recommend</th>
            <th style="padding:6px;border-bottom:2px solid #334155;overflow-wrap:anywhere;word-break:break-word">Head to head result</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      </div>`
          : '<p style="color:#94a3b8;margin:0">No matching fixtures.</p>'
      }
    </section>`;
}

function recommendationSection(
  title: string,
  rows: TeamStatRow[],
  criteria: ScanCriteria,
  showLatestSeason = false,
  allRows: TeamStatRow[] = rows,
): string {
  const rowsByFixture = new Map<number, TeamStatRow[]>();
  for (const row of allRows) {
    const fixtureId = row.nextFixture?.fixtureId;
    if (fixtureId === undefined) continue;
    const fixtureRows = rowsByFixture.get(fixtureId) ?? [];
    fixtureRows.push(row);
    rowsByFixture.set(fixtureId, fixtureRows);
  }
  const entries = rows
    .map((row) => {
      const allRecommendations = displayRecommendations(row, criteria);
      // Hide the team when it only qualifies for "No clean sheet ..." metrics.
      const recommendations = allRecommendations.every((metric) =>
        isNoCleanSheetKey(metric.key),
      )
        ? []
        : allRecommendations;
      return {
        row,
        opponent: opponentRowForFixture(
          row,
          rowsByFixture.get(row.nextFixture?.fixtureId ?? -1),
          allRows,
        ),
        h2h: previousMeetingsForRow(row),
        form: latestMatchesHtml(row),
        metrics: showLatestSeason
          ? recommendations.map((metric) => ({
              ...metric,
              comparison: metricComparison(row, metric.key, criteria),
            }))
          : recommendations,
      };
    })
    .filter((entry) => entry.metrics.length > 0)
    .sort((a, b) => {
      const aKey = fixtureSortValue(a.row);
      const bKey = fixtureSortValue(b.row);
      if (aKey.date !== bKey.date) return aKey.date - bKey.date;
      if (aKey.fixtureId !== bKey.fixtureId) return aKey.fixtureId - bKey.fixtureId;
      if (aKey.homeOrder !== bKey.homeOrder) return aKey.homeOrder - bKey.homeOrder;
      return aKey.teamName.localeCompare(bKey.teamName);
    });

  const rowsHtml = entries
    .map(
      ({ row, metrics, h2h, form, opponent }, index) => `
        <tr style="background:${index % 2 === 0 ? '#111827' : '#1e293b'};border-bottom:1px solid #334155">
          <td style="padding:6px;font-weight:600;color:#f8fafc;overflow-wrap:anywhere;word-break:break-word">${teamCell(row)}</td>
          <td style="padding:6px;overflow-wrap:anywhere;word-break:break-word">${renderMetricBadges(metrics)}</td>
          <td style="padding:6px;color:#cbd5e1;overflow-wrap:anywhere;word-break:break-word">${fixtureLabel(
            row,
            opponent,
          )}</td>
          <td style="padding:6px;overflow-wrap:anywhere;word-break:break-word">${form}</td>
          <td style="padding:6px;color:#cbd5e1;overflow-wrap:anywhere;word-break:break-word">${previousMeetingsHtml(
            h2h,
            row.teamName,
          )}</td>
        </tr>`,
    )
    .join('');

  return `
    <section style="width:100%;box-sizing:border-box;margin:0 0 20px;padding:12px;background:#0f172a;border:1px solid #334155;border-radius:8px">
      <h2 style="font-size:16px;margin:0 0 8px;color:#f8fafc;text-align:left">${title}</h2>
      ${
        entries.length > 0
          ? `<div style="width:100%;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch">
      <table style="border-collapse:collapse;width:100%;max-width:100%;table-layout:fixed;font-size:12px;word-break:break-word;overflow-wrap:anywhere;border:1px solid #334155;border-radius:6px;overflow:hidden">
        <colgroup>
          <col style="width:20%" />
          <col style="width:29%" />
          <col style="width:16%" />
          <col style="width:21%" />
          <col style="width:14%" />
        </colgroup>
        <thead>
          <tr style="text-align:left;color:#cbd5e1;background:#1e293b">
            <th style="padding:6px;border-bottom:2px solid #334155;overflow-wrap:anywhere;word-break:break-word">Team</th>
            <th style="padding:6px;border-bottom:2px solid #334155;overflow-wrap:anywhere;word-break:break-word">${
              showLatestSeason ? 'Recommend (latest/Season)' : 'Recommend'
            }</th>
            <th style="padding:6px;border-bottom:2px solid #334155;overflow-wrap:anywhere;word-break:break-word">Next match</th>
            <th style="padding:6px;border-bottom:2px solid #334155;overflow-wrap:anywhere;word-break:break-word">Form</th>
            <th style="padding:6px;border-bottom:2px solid #334155;overflow-wrap:anywhere;word-break:break-word">Head to head result</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      </div>`
          : '<p style="color:#94a3b8;margin:0">No qualifying teams.</p>'
      }
    </section>`;
}

/** Builds the email with the same fixed criteria used for the daily view. */
export function buildEmailHtml(
  payload: ScanPayload,
  now: Date = new Date(),
  window: EmailWindow = {},
): string {
  const normalized = normalizeEmailWindow(window, now);
  const latestRows = selectHighlights(payload, now, normalized);
  const fullSeasonCriteria = seasonCriteria();
  const fullSeasonRows = rowsForCriteria(
    payload,
    fullSeasonCriteria,
    normalized.upcomingFrom,
    normalized.daysAhead,
  );
  const seasonHeadToHeadRows = rowsForSeasonHeadToHead(
    payload,
    EMAIL_CRITERIA,
    normalized.upcomingFrom,
    normalized.daysAhead,
  );
  const dateStr = now.toLocaleDateString('en-GB', {
    timeZone: 'Asia/Bangkok',
    dateStyle: 'full',
  });
  const refreshStatus = payload.refreshStatus;
  const refreshLeagueLabel = (id: number): string => {
    const league = leagueById(id);
    return league
      ? `${league.name} (${league.country})`
      : `League ${id}`;
  };
  const failedLeagues = (refreshStatus?.failedLeagueIds ?? [])
    .map(refreshLeagueLabel)
    .join(', ');
  const unavailableLeagues = (refreshStatus?.unavailableLeagueIds ?? [])
    .map(refreshLeagueLabel)
    .join(', ');
  const unavailableNotice = unavailableLeagues
    ? `<p style="margin:0 0 12px;padding:8px;background:#422006;color:#fef3c7;border:1px solid #d97706;border-radius:6px"><strong>No provider data available (treated as complete):</strong> ${unavailableLeagues}.</p>`
    : '';
  const refreshNotice = refreshStatus
    ? refreshStatus.complete
      ? `<p style="margin:0 0 12px;padding:8px;background:#14532d;color:#dcfce7;border:1px solid #22c55e;border-radius:6px;font-weight:600">Provider refresh complete: ${refreshStatus.completedLeagueIds.length}/${LEAGUES.length} leagues completed or unavailable today.</p>${unavailableNotice}`
      : `<p style="margin:0 0 12px;padding:8px;background:#451a03;color:#fef3c7;border:1px solid #f59e0b;border-radius:6px"><strong>Provider refresh incomplete.</strong> ${refreshStatus.completedLeagueIds.length}/${LEAGUES.length} leagues completed. Failed or incomplete leagues: ${failedLeagues || 'unknown'}.</p>`
    : '';

  return `
  <style>
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      background: #020617 !important;
      background-color: #020617 !important;
    }
  </style>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;min-height:100vh;margin:0;padding:0;background:#020617;background-color:#020617">
    <tr>
    <td align="center" style="width:100%;padding:0;background:#020617;background-color:#020617">
  <div style="width:100%;max-width:760px;min-width:0;min-height:100vh;box-sizing:border-box;padding:16px 8px;background:#020617;background-color:#020617;font-family:Arial,Helvetica,sans-serif;color:#f8fafc;margin:0;overflow-wrap:anywhere;word-break:break-word">
  ${refreshNotice}
  <p style="width:100%;box-sizing:border-box;color:#cbd5e1;margin:0">
      ${dateStr} · Upcoming within ${normalized.daysAhead} calendar days ·
      Quality threshold ${EMAIL_CRITERIA.threshold}% · Latest matches
      ${EMAIL_CRITERIA.lastN} · Minimum completed matches
      ${EMAIL_CRITERIA.minMatchesPlayed} · ${latestRows.length} qualifying team row(s)
    </p>

    ${headToHeadSection(
      '1) Matches where two opposing teams share a recommendation',
      latestRows,
      EMAIL_CRITERIA,
      'latest',
    )}
    ${headToHeadSection(
      '2) Matches where two opposing teams share a recommendation (full current season)',
      seasonHeadToHeadRows,
      EMAIL_CRITERIA,
      'season',
    )}
    ${recommendationSection(
      '3) Team and Recommend — latest 10 matches',
      latestRows,
      EMAIL_CRITERIA,
      true,
      payload.rows,
    )}
    ${recommendationSection(
      '4) Team and Recommend — full current season',
      fullSeasonRows,
      fullSeasonCriteria,
      false,
      payload.rows,
    )}

    <p style="color:#94a3b8;font-size:12px;margin-top:24px">
      Section 3 uses the latest 10 current-season matches. Section 4 leaves
      Stat Latest matches blank and scans all current-season matches. Source:
      ${payload.source}. Generated ${new Date(payload.generatedAt).toISOString()}.
    </p>
  </div>
      </td>
    </tr>
  </table>`;
}

export function buildEmailSubject(
  payload: ScanPayload,
  now: Date = new Date(),
  window: EmailWindow = {},
): string {
  const count = selectHighlights(payload, now, window).length;
  const dateStr = now.toLocaleDateString('en-GB', {
    timeZone: 'Asia/Bangkok',
  });
  return `⚽ Sport Advisor — ${count} highlight${
    count === 1 ? '' : 's'
  } for ${dateStr}`;
}
