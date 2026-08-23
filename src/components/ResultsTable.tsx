import { useMemo, useState } from 'react';
import {
  MetricKey,
  METRIC_KEYS,
  METRIC_LABELS,
  ScanCriteria,
  TeamStatRow,
} from '../../shared/types';
import { metricQualifies, MIN_RELIABLE_SAMPLE, formPoints } from '../../shared/stats';
import { StreakDots } from './StreakDots';
import { FormBadges } from './FormBadges';

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
}

type ColumnFilters = {
  team: string;
  league: string;
  next: string;
  metrics: Record<MetricKey, string>; // min % as string
};

function emptyFilters(): ColumnFilters {
  return {
    team: '',
    league: '',
    next: '',
    metrics: METRIC_KEYS.reduce(
      (acc, k) => ({ ...acc, [k]: '' }),
      {} as Record<MetricKey, string>,
    ),
  };
}

type SortColumn = 'team' | 'league' | 'next' | 'form' | 'recommend' | MetricKey;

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
    METRIC_KEYS.filter(
      (k) => criteria.enabledMetrics[k] && metricQualifies(r.lastN[k], criteria.threshold),
    ).length;

  /** Returns a comparable value for a column, or null if the row has no data
   * for it (nulls always sort to the end, regardless of direction). */
  const sortValue = (r: TeamStatRow, col: SortColumn): number | string | null => {
    if (col === 'team') return r.teamName.toLowerCase();
    if (col === 'league') return r.leagueName.toLowerCase();
    if (col === 'next') return r.nextFixture?.date ? new Date(r.nextFixture.date).getTime() : null;
    if (col === 'form') {
      const f = r.form ?? [];
      return f.length > 0 ? formPoints(f) : null;
    }
    if (col === 'recommend') return recommendedCount(r);
    return r.lastN[col].percent;
  };

  const filtered = useMemo(() => {
    const result = rows.filter((r) => {
      if (
        filters.team &&
        !r.teamName.toLowerCase().includes(filters.team.toLowerCase())
      )
        return false;
      if (
        filters.league &&
        !r.leagueName.toLowerCase().includes(filters.league.toLowerCase())
      )
        return false;
      if (filters.next) {
        const opp = r.nextFixture?.opponent?.toLowerCase() ?? '';
        if (!opp.includes(filters.next.toLowerCase())) return false;
      }
      for (const k of METRIC_KEYS) {
        const min = filters.metrics[k];
        if (min !== '') {
          const p = r.lastN[k].percent;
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
      <table className="min-w-full border-collapse text-sm">
        <thead>
          <tr className="bg-slate-100 text-left">
            <th className="sticky left-0 z-10 bg-slate-100 px-4 py-3 font-semibold">
              <SortHeader col="team" label="Team" />
            </th>
            <th className="px-4 py-3 font-semibold whitespace-nowrap">
              <SortHeader col="league" label="League" />
            </th>
            <th className="px-4 py-3 font-semibold whitespace-nowrap">
              <SortHeader col="next" label="Next match" />
            </th>
            {METRIC_KEYS.map((k) => (
              <th key={k} className="px-4 py-3 font-semibold whitespace-nowrap">
                <SortHeader col={k} label={METRIC_LABELS[k]} />
              </th>
            ))}
            <th className="px-4 py-3 font-semibold whitespace-nowrap">
              <SortHeader col="form" label="Form" />
            </th>
            <th className="min-w-[200px] px-4 py-3 font-semibold">
              <SortHeader col="recommend" label="Recommend" />
            </th>
          </tr>
          {/* Per-column filter row */}
          <tr className="bg-slate-50">
            <th className="sticky left-0 z-10 bg-slate-50 px-2 py-1.5">
              <input
                value={filters.team}
                onChange={(e) =>
                  setFilters({ ...filters, team: e.target.value })
                }
                placeholder="filter…"
                className="w-28 rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-1.5">
              <input
                value={filters.league}
                onChange={(e) =>
                  setFilters({ ...filters, league: e.target.value })
                }
                placeholder="filter…"
                className="w-28 rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-1.5">
              <input
                value={filters.next}
                onChange={(e) =>
                  setFilters({ ...filters, next: e.target.value })
                }
                placeholder="opponent…"
                className="w-28 rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            {METRIC_KEYS.map((k) => (
              <th key={k} className="px-2 py-1.5">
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
                  className="w-16 rounded border border-slate-300 px-2 py-1 text-xs font-normal"
                />
              </th>
            ))}
            <th className="px-2 py-1.5" />
            <th className="px-2 py-1.5" />
          </tr>
        </thead>
        <tbody>
          {filtered.map((r) => (
            <tr
              key={`${r.leagueId}-${r.teamId}`}
              className="border-t border-slate-100 hover:bg-slate-50"
            >
              <td className="sticky left-0 z-10 bg-white px-4 py-3 align-top font-medium">
                {r.teamName}
              </td>
              <td className="px-4 py-3 align-top text-slate-600 whitespace-nowrap">
                {r.leagueName}
              </td>
              <td className="px-4 py-3 align-top whitespace-nowrap">
                {r.nextFixture ? (
                  <div className="flex flex-col leading-tight">
                    <span className="text-slate-700">
                      vs {r.nextFixture.opponent}{' '}
                      <span className="text-xs text-slate-400">
                        ({r.nextFixture.home ? 'Home' : 'Away'})
                      </span>
                    </span>
                    <span className="text-xs text-slate-400">
                      {new Date(r.nextFixture.date).toLocaleString('en-GB', {
                        timeZone: 'Asia/Bangkok',
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </td>
              {METRIC_KEYS.map((k) => {
                const stat = r.lastN[k];
                // Purely informational: annotate (don't hide/exclude) stats
                // built from few real matches, so users can judge confidence
                // themselves — e.g. early in a new season, or on data sources
                // like TheSportsDB's free tier that can return very sparse
                // history for some leagues (MLS).
                const thinData =
                  stat.percent !== null && stat.sampleSize < MIN_RELIABLE_SAMPLE;
                const qualifies = metricQualifies(stat, criteria.threshold);
                return (
                  <td key={k} className="px-4 py-3 align-top whitespace-nowrap">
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
                      <StreakDots latest5={stat.latest5} />
                    </div>
                  </td>
                );
              })}
              <td className="px-4 py-3 align-top whitespace-nowrap">
                <FormBadges form={r.form} />
              </td>
              <td className="min-w-[200px] px-4 py-3 align-top">
                {(() => {
                  const recommended = METRIC_KEYS.filter(
                    (k) =>
                      criteria.enabledMetrics[k] &&
                      metricQualifies(r.lastN[k], criteria.threshold),
                  ).map((k) => METRIC_LABELS[k]);
                  return recommended.length > 0 ? (
                    <div className="flex flex-col gap-1">
                      {recommended.map((label) => (
                        <span key={label} className="font-semibold text-qualify">
                          {label}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-slate-400">—</span>
                  );
                })()}
              </td>
            </tr>
          ))}
          {filtered.length === 0 && (
            <tr>
              <td
                colSpan={5 + METRIC_KEYS.length}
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

