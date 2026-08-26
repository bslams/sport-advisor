import { useMemo, useState } from 'react';
import {
  countryFlagCode,
  formatRound,
  formatTeamWithRank,
  leagueById,
} from '../../shared/leagues';
import {
  MetricKey,
  METRIC_KEYS,
  METRIC_LABELS,
  ScanCriteria,
  TeamStatRow,
} from '../../shared/types';
import {
  metricQualifies,
  MIN_RELIABLE_SAMPLE,
  formPoints,
  recommendedMetrics,
  getCriteriaMetricStat,
  getMetricStat,
  aggregateMetric,
} from '../../shared/stats';
import { StreakDots } from './StreakDots';
import { FormBadges } from './FormBadges';

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
}

type ColumnFilters = {
  team: string;
  next: string;
  recommend: string;
  metrics: Record<DisplayMetricKey, string>; // min % as string
};

type CombinedMetricKey =
  | 'scoreBothH'
  | 'noScoreBothH'
  | 'cleanSheetBothH'
  | 'noCleanSheetBothH';
type DisplayMetricKey = MetricKey | CombinedMetricKey;

const COMBINED_METRIC_KEYS: CombinedMetricKey[] = [
  'scoreBothH',
  'noScoreBothH',
  'cleanSheetBothH',
  'noCleanSheetBothH',
];

const COMBINED_METRIC_LABELS: Record<CombinedMetricKey, string> = {
  scoreBothH: 'Score both halves',
  noScoreBothH: 'No score both halves',
  cleanSheetBothH: 'Clean sheet both halves',
  noCleanSheetBothH: 'No clean sheet both halves',
};

const DISPLAY_METRIC_KEYS: DisplayMetricKey[] = [
  ...METRIC_KEYS.slice(0, METRIC_KEYS.indexOf('bttsYes')),
  ...COMBINED_METRIC_KEYS,
  ...METRIC_KEYS.slice(METRIC_KEYS.indexOf('bttsYes')),
];

function displayMetricLabel(key: DisplayMetricKey): string {
  return key in COMBINED_METRIC_LABELS
    ? COMBINED_METRIC_LABELS[key as CombinedMetricKey]
    : METRIC_LABELS[key as MetricKey];
}

function displayMetricStat(
  row: TeamStatRow,
  key: DisplayMetricKey,
  criteria: ScanCriteria,
) {
  if (!(key in COMBINED_METRIC_LABELS)) {
    return getCriteriaMetricStat(row, key as MetricKey, criteria);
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
  return aggregateMetric(history, first.impliedPercent);
}

function recommendedDisplayMetrics(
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

function emptyFilters(): ColumnFilters {
  return {
    team: '',
    next: '',
    recommend: '',
    metrics: DISPLAY_METRIC_KEYS.reduce(
      (acc, k) => ({ ...acc, [k]: '' }),
      {} as Record<DisplayMetricKey, string>,
    ),
  };
}

type SortColumn = 'team' | 'next' | 'form' | 'recommend' | DisplayMetricKey;

export function ResultsTable({ rows, criteria }: Props) {
  const [filters, setFilters] = useState<ColumnFilters>(emptyFilters);
  // Default sort stays "Next match" ascending (earliest first), same as before.
  const [sortColumn, setSortColumn] = useState<SortColumn>('next');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const toggleSort = (col: SortColumn) => {
    if (col === sortColumn) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortColumn(col);
      setSortDir('asc');
    }
  };

  const recommendedCount = (r: TeamStatRow) =>
    recommendedDisplayMetrics(r, criteria).length;

  /** Returns a comparable value for a column, or null if the row has no data
   * for it (nulls always sort to the end, regardless of direction). */
  const sortValue = (r: TeamStatRow, col: SortColumn): number | string | null => {
    if (col === 'team') return r.teamName.toLowerCase();
    if (col === 'next') return r.nextFixture?.date ? new Date(r.nextFixture.date).getTime() : null;
    if (col === 'form') {
      const f = r.form ?? [];
      return f.length > 0 ? formPoints(f) : null;
    }
    if (col === 'recommend') return recommendedCount(r);
    return displayMetricStat(r, col, criteria).percent;
  };

  const filtered = useMemo(() => {
    const result = rows.filter((r) => {
      if (
        filters.team &&
        !r.teamName.toLowerCase().includes(filters.team.toLowerCase()) &&
        !r.leagueName.toLowerCase().includes(filters.team.toLowerCase())
      )
        return false;
      if (filters.next) {
        const opp = r.nextFixture?.opponent?.toLowerCase() ?? '';
        if (!opp.includes(filters.next.toLowerCase())) return false;
      }
      if (
        filters.recommend &&
        !recommendedDisplayMetrics(r, criteria).some((k) =>
          displayMetricLabel(k)
            .toLowerCase()
            .includes(filters.recommend.toLowerCase()),
        )
      )
        return false;
      for (const k of DISPLAY_METRIC_KEYS) {
        const min = filters.metrics[k];
        if (min !== '') {
          const p = displayMetricStat(r, k, criteria).percent;
          if (p === null || p < Number(min)) return false;
        }
      }
      return true;
    });

    // Generic sort: rows missing a value for the chosen column always sort
    // last, regardless of direction (keeps "no data" rows out of the way).
    const dir = sortDir === 'asc' ? 1 : -1;
    return result.sort((a, b) => {
      const va = sortValue(a, sortColumn);
      const vb = sortValue(b, sortColumn);
      const aMissing = va === null;
      const bMissing = vb === null;
      if (aMissing && bMissing) return 0;
      if (aMissing) return 1;
      if (bMissing) return -1;
      if (typeof va === 'string' && typeof vb === 'string') {
        return va.localeCompare(vb) * dir;
      }
      return ((va as number) - (vb as number)) * dir;
    });
  }, [rows, filters, sortColumn, sortDir, criteria]);

  const SortHeader = ({ col, label }: { col: SortColumn; label: string }) => (
    <button
      type="button"
      onClick={() => toggleSort(col)}
      className="flex items-center gap-1 font-semibold hover:text-emerald-700"
      title={`Sort by ${label}`}
    >
      {label}
      <span className="text-xs text-slate-400">
        {sortColumn === col ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
      </span>
    </button>
  );

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <table className="min-w-full border-collapse text-sm border border-slate-100">
        <thead>
          {/* Top grouping row: show group headings for 1H / 2H / FT and span non-metric columns */}
          <tr className="bg-slate-100 text-left">
            <th rowSpan={2} className="sticky left-0 z-10 bg-slate-100 px-3 py-2 font-semibold border-l border-slate-100 first:border-l-0">
              <SortHeader col="team" label="Team" />
            </th>
            <th rowSpan={2} className="max-w-[180px] px-3 py-2 font-semibold whitespace-nowrap border-l border-slate-100 first:border-l-0">
              <SortHeader col="next" label="Next match" />
            </th>
            <th rowSpan={2} className="min-w-[240px] px-3 py-2 font-semibold border-l border-slate-100 first:border-l-0">
              <SortHeader col="recommend" label="Recommend (Latest/Season)" />
            </th>
            {/* compute column spans for groups based on METRIC_KEYS */}
            {(() => {
              const firstHalf = [
                'score1H',
                'noScore1H',
                'cleanSheet1H',
                'noCleanSheet1H',
              ] as const;
              const secondHalf = [
                'score2H',
                'noScore2H',
                'cleanSheet2H',
                'noCleanSheet2H',
              ] as const;
              const fullTime = [
                'scoreFT',
                'noScoreFT',
                'cleanSheetFT',
                'noCleanSheetFT',
              ] as const;

              const groupFor = (keys: readonly string[]) =>
                DISPLAY_METRIC_KEYS.filter((k) => keys.includes(k)).length;

              const fhCount = groupFor(firstHalf as unknown as string[]);
              const shCount = groupFor(secondHalf as unknown as string[]);
              const ftCount = groupFor(fullTime as unknown as string[]);

              const elems: JSX.Element[] = [];
               if (fhCount > 0) elems.push(
                <th key="group-1h" colSpan={fhCount} className="px-2 py-2 text-center font-semibold border-l border-slate-100 first:border-l-0">
                  1st-half
                </th>,
              );
              if (shCount > 0) elems.push(
                <th key="group-2h" colSpan={shCount} className="px-2 py-2 text-center font-semibold border-l border-slate-100 first:border-l-0">
                  2nd-half
                </th>,
              );
              if (ftCount > 0) elems.push(
                <th key="group-ft" colSpan={ftCount} className="px-2 py-2 text-center font-semibold border-l border-slate-100 first:border-l-0">
                  Full-time
                </th>,
              );

              // Any remaining metrics (not part of the three groups) should be
              // shown as single columns in the top row so they align with the
              // metric-level headers below. We'll render a th for each of them
              // with rowSpan=1 (they will be skipped in the sort-header row).
              const groupedKeys = new Set<string>([
                ...firstHalf,
                ...secondHalf,
                ...fullTime,
              ] as string[]);
              DISPLAY_METRIC_KEYS.forEach((k) => {
                if (!groupedKeys.has(k)) {
                  elems.push(
                    <th key={`group-${k}`} rowSpan={2} className="px-2 py-2 font-semibold border-l border-slate-100 first:border-l-0">
                      {COMBINED_METRIC_KEYS.includes(k as CombinedMetricKey) ? (
                        <SortHeader col={k} label={displayMetricLabel(k)} />
                      ) : (
                        displayMetricLabel(k)
                      )}
                    </th>,
                  );
                }
              });

              return elems;
            })()}
            <th rowSpan={2} className="px-3 py-2 font-semibold whitespace-nowrap border-l border-slate-100 first:border-l-0">
              <SortHeader col="form" label="Form" />
            </th>
          </tr>

          {/* Metric-level sort header row (only metrics that are part of groups
              are rendered here; non-grouped metrics were already given a
              rowSpan=2 above). */}
           <tr className="bg-slate-100 text-left">
            {DISPLAY_METRIC_KEYS.map((k) => {
              // Skip metrics that were rendered as standalone headers above
              const grouped = [
                'score1H',
                'noScore1H',
                'cleanSheet1H',
                'noCleanSheet1H',
                'score2H',
                'noScore2H',
                'cleanSheet2H',
                'noCleanSheet2H',
                'scoreFT',
                'noScoreFT',
                'cleanSheetFT',
                'noCleanSheetFT',
              ];
              if (!grouped.includes(k)) return null;
               return (
                 <th key={k} className="min-w-[100px] px-2 py-2 font-semibold border-l border-slate-100 first:border-l-0">
                   <SortHeader col={k} label={displayMetricLabel(k)} />
                 </th>
               );
            })}
          </tr>
          {/* Per-column filter row */}
           <tr className="bg-slate-50">
            <th className="sticky left-0 z-10 bg-slate-50 px-2 py-1 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.team}
                onChange={(e) =>
                  setFilters({ ...filters, team: e.target.value })
                }
                placeholder="team/league…"
                className="w-24 rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-1 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.next}
                onChange={(e) =>
                  setFilters({ ...filters, next: e.target.value })
                }
                placeholder="opponent…"
                className="w-24 rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-1 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.recommend}
                onChange={(e) =>
                  setFilters({ ...filters, recommend: e.target.value })
                }
                placeholder="search metric…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            {DISPLAY_METRIC_KEYS.map((k) => (
              <th key={k} className="px-1.5 py-1 border-l border-slate-100 first:border-l-0">
                <input
                  value={filters.metrics[k]}
                  onChange={(e) =>
                    setFilters({
                      ...filters,
                      metrics: { ...filters.metrics, [k]: e.target.value },
                    })
                  }
                  placeholder="min %"
                  inputMode="numeric"
                  className="w-14 rounded border border-slate-300 px-1.5 py-1 text-xs font-normal"
                />
              </th>
            ))}
            <th className="px-2 py-1 border-l border-slate-100 first:border-l-0" />
          </tr>
        </thead>
        <tbody>
          {filtered.map((r) => {
            const flagCode = countryFlagCode(leagueById(r.leagueId)?.country ?? '');
            const nextRound = formatRound(r.nextFixture?.round);
            return (
            <tr
              key={`${r.leagueId}-${r.teamId}-${r.nextFixture?.phase ?? 'main'}`}
              className="border-t border-slate-100 hover:bg-slate-50"
            >
              <td className="sticky left-0 z-10 bg-white px-3 py-2 align-top font-medium">
                {formatTeamWithRank(r.teamName, r.teamRank)}{' '}
                <span className="text-xs font-normal text-slate-400">
                  ({r.leagueName}
                  {flagCode && (
                    <img
                      src={`https://flagcdn.com/16x12/${flagCode}.png`}
                      alt=""
                      className="ml-1 inline-block h-[9px] w-3 align-[1px]"
                    />
                  )}
                  )
                </span>
              </td>
              <td className="max-w-[180px] px-3 py-2 align-top">
                {r.nextFixture ? (
                  <div className="flex flex-col leading-tight">
                    <span className="text-slate-700">
                      vs {formatTeamWithRank(
                        r.nextFixture.opponent,
                        r.nextFixture.opponentRank,
                      )}{' '}
                      <span className="text-xs whitespace-nowrap text-slate-400">
                        ({r.nextFixture.home ? 'Home' : 'Away'})
                      </span>
                    </span>
                    <span className="text-xs whitespace-nowrap text-slate-400">
                      {new Date(r.nextFixture.date).toLocaleString('en-GB', {
                        timeZone: 'Asia/Bangkok',
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    {nextRound && (
                      <span className="text-xs whitespace-nowrap text-slate-400">
                        round: {nextRound}
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </td>
              <td className="min-w-[240px] px-3 py-2 align-top">
                {(() => {
                  const recommended = recommendedDisplayMetrics(r, criteria).map((k) => {
                    const latestStat = displayMetricStat(r, k, criteria);
                    const seasonStat = COMBINED_METRIC_KEYS.includes(k as CombinedMetricKey)
                      ? displayMetricStat(r, k, { ...criteria, lastN: NaN })
                      : getMetricStat(r.season, k as MetricKey);
                    return {
                      key: k,
                      metricLabel: displayMetricLabel(k),
                      percentages:
                        latestStat.percent !== null && seasonStat.percent !== null
                          ? `(${latestStat.percent}%:${seasonStat.percent}%)`
                          : null,
                    };
                  });
                  return recommended.length > 0 ? (
                    <div className="flex flex-col gap-1">
                      {recommended.map(({ key, metricLabel, percentages }) => (
                        <span key={key} className="whitespace-nowrap font-semibold text-qualify">
                          {metricLabel}
                          {percentages && (
                            <span className="block font-normal text-slate-500">
                              {percentages}
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-slate-400">—</span>
                  );
                })()}
              </td>
              {DISPLAY_METRIC_KEYS.map((k) => {
                const stat = displayMetricStat(r, k, criteria);
                const seasonStat = getMetricStat(r.season, k as MetricKey);
                const calculatedSeasonStat = aggregateMetric(
                  seasonStat.history,
                  seasonStat.impliedPercent,
                );
                // Purely informational: annotate (don't hide/exclude) stats
                // built from few real matches, so users can judge confidence
                // themselves — e.g. early in a new season, or on data sources
                // like TheSportsDB's free tier that can return very sparse
                // history for some leagues (MLS).
                const thinData =
                  stat.percent !== null && stat.sampleSize < MIN_RELIABLE_SAMPLE;
                const qualifies = metricQualifies(stat, criteria.threshold);
                const showSeasonStat =
                  stat.percent !== null &&
                  calculatedSeasonStat.percent !== null &&
                  Number.isFinite(criteria.lastN);
                return (
                  <td key={k} className="px-2 py-2 align-top">
                    <div className="flex flex-col gap-1">
                      <span
                        className={
                          stat.percent === null
                            ? 'text-slate-400'
                            : qualifies
                              ? 'font-semibold text-qualify'
                              : 'text-slate-700'
                        }
                        title={
                          thinData
                            ? `Based on only ${stat.sampleSize} match(es) of real data — treat with caution`
                            : undefined
                        }
                      >
                        {stat.percent === null ? 'no data' : `${stat.percent}%`}
                        {stat.impliedPercent !== null && (
                          <span className="ml-1 text-xs text-slate-400">
                            (mkt {stat.impliedPercent}%)
                          </span>
                        )}
                        {thinData && (
                          <span className="ml-1 text-xs text-amber-600">
                            (n={stat.sampleSize})
                          </span>
                        )}
                      </span>
                      {showSeasonStat && (
                        <span className="text-xs text-slate-500">
                          Season: {calculatedSeasonStat.percent}%
                        </span>
                      )}
                      <StreakDots latest5={stat.latest5} />
                    </div>
                  </td>
                );
              })}
              <td className="px-3 py-2 align-top whitespace-nowrap">
                <FormBadges form={r.form} />
              </td>
            </tr>
            );
          })}
          {filtered.length === 0 && (
            <tr>
              <td
                colSpan={5 + DISPLAY_METRIC_KEYS.length}
                className="px-4 py-8 text-center text-slate-400"
              >
                No teams match the current filters.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
