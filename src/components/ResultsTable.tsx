import { useMemo, useState } from 'react';
import {
  MetricKey,
  METRIC_KEYS,
  METRIC_LABELS,
  ScanCriteria,
  TeamStatRow,
} from '../../shared/types';
import { metricQualifies } from '../../shared/stats';
import { StreakDots } from './StreakDots';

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

export function ResultsTable({ rows, criteria }: Props) {
  const [filters, setFilters] = useState<ColumnFilters>(emptyFilters);

  const filtered = useMemo(() => {
    return rows.filter((r) => {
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
  }, [rows, filters]);

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <table className="min-w-full border-collapse text-sm">
        <thead>
          <tr className="bg-slate-100 text-left">
            <th className="sticky left-0 z-10 bg-slate-100 px-3 py-2 font-semibold">
              Team
            </th>
            <th className="px-3 py-2 font-semibold">League</th>
            <th className="px-3 py-2 font-semibold whitespace-nowrap">Next match</th>
            {METRIC_KEYS.map((k) => (
              <th key={k} className="px-3 py-2 font-semibold whitespace-nowrap">
                {METRIC_LABELS[k]}
              </th>
            ))}
          </tr>
          {/* Per-column filter row */}
          <tr className="bg-slate-50">
            <th className="sticky left-0 z-10 bg-slate-50 px-2 py-1">
              <input
                value={filters.team}
                onChange={(e) =>
                  setFilters({ ...filters, team: e.target.value })
                }
                placeholder="filter…"
                className="w-28 rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-1">
              <input
                value={filters.league}
                onChange={(e) =>
                  setFilters({ ...filters, league: e.target.value })
                }
                placeholder="filter…"
                className="w-28 rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-1">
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
              <th key={k} className="px-2 py-1">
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
          </tr>
        </thead>
        <tbody>
          {filtered.map((r) => (
            <tr
              key={`${r.leagueId}-${r.teamId}`}
              className="border-t border-slate-100 hover:bg-slate-50"
            >
              <td className="sticky left-0 z-10 bg-white px-3 py-2 font-medium">
                {r.teamName}
              </td>
              <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                {r.leagueName}
              </td>
              <td className="px-3 py-2 whitespace-nowrap">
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
                const qualifies = metricQualifies(stat, criteria.threshold);
                return (
                  <td key={k} className="px-3 py-2 whitespace-nowrap">
                    <div className="flex flex-col gap-1">
                      <span
                        className={
                          stat.percent === null
                            ? 'text-slate-400'
                            : qualifies
                              ? 'font-semibold text-qualify'
                              : 'text-slate-700'
                        }
                      >
                        {stat.percent === null ? 'no data' : `${stat.percent}%`}
                        {stat.impliedPercent !== null && (
                          <span className="ml-1 text-xs text-slate-400">
                            (mkt {stat.impliedPercent}%)
                          </span>
                        )}
                      </span>
                      <StreakDots latest5={stat.latest5} />
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
          {filtered.length === 0 && (
            <tr>
              <td
                colSpan={3 + METRIC_KEYS.length}
                className="px-3 py-8 text-center text-slate-400"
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

