import { useMemo, useState, type ReactNode } from 'react';
import {
  countryFlagCode,
  formatRound,
  formatTeamWithRank,
  leagueById,
} from '../../shared/leagues';
import {
  MetricKey,
  ScanCriteria,
  TeamStatRow,
} from '../../shared/types';
import {
  metricQualifies,
  MIN_RELIABLE_SAMPLE,
  getMetricStat,
  aggregateMetric,
} from '../../shared/stats';
import {
  COMBINED_METRIC_KEYS,
  HALF_COMPARISON_KEYS,
  DISPLAY_METRIC_KEYS,
  displayMetricLabel,
  displayMetricStat,
  emptyResultsFilters,
  filterAndSortResults,
  recommendedDisplayMetrics,
  normalizeTeamForMatch,
  ResultsSortColumn,
} from '../lib/resultsView';
import type { CombinedMetricKey } from '../lib/resultsView';
import { StreakDots } from './StreakDots';
import { FormBadges, recordCountClass, teamRecordCounts } from './FormBadges';
import {
  leagueCountryName,
  latestMatchesForRow,
  previousMeetingsForRow,
} from '../lib/headToHead';

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
}

function seasonStatFor(
  row: TeamStatRow,
  key: CombinedMetricKey | MetricKey,
  criteria: ScanCriteria,
) {
  return [...COMBINED_METRIC_KEYS, ...HALF_COMPARISON_KEYS].includes(
    key as CombinedMetricKey,
  )
    ? displayMetricStat(row, key, { ...criteria, lastN: NaN })
    : getMetricStat(row.season, key as MetricKey);
}

export function ResultsTable({ rows, criteria, allRows = rows }: Props) {
  type FormVenue = 'all' | 'home' | 'away';
  const [filters, setFilters] = useState(emptyResultsFilters);
  const [showTable, setShowTable] = useState(true);
  const [showFilters, setShowFilters] = useState(true);
  const [formModalRow, setFormModalRow] = useState<TeamStatRow | null>(null);
  const [formModalCellKey, setFormModalCellKey] = useState<string | null>(null);
  const [formVenues, setFormVenues] = useState<Record<string, FormVenue>>({});
  // Default sort stays "Next match" ascending (earliest first), same as before.
  const [sortColumn, setSortColumn] = useState<ResultsSortColumn>('next');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const toggleSort = (col: ResultsSortColumn) => {
    if (col === sortColumn) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortColumn(col);
      setSortDir('asc');
    }
  };

  const filtered = useMemo(() => {
    return filterAndSortResults(
      rows,
      criteria,
      filters,
      sortColumn,
      sortDir,
      allRows,
    );
  }, [rows, allRows, filters, sortColumn, sortDir, criteria]);
  const teamSearchOptions = useMemo(
    () =>
      [...new Set(rows.map((row) => row.leagueName).filter(Boolean))].sort(
        (a, b) => a.localeCompare(b),
      ),
    [rows],
  );

  const SortHeader = ({ col, label }: { col: ResultsSortColumn; label: ReactNode }) => (
    <button
      type="button"
      onClick={() => toggleSort(col)}
      className="flex items-center gap-1 font-semibold"
      title={`Sort by ${label}`}
    >
      {label}
      <span className="text-xs text-slate-400">
        {sortColumn === col ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
      </span>
    </button>
  );

  const FormHistory = ({
    row,
    cellKey,
  }: {
    row?: TeamStatRow;
    cellKey: string;
  }) => {
    if (!row) return <span className="text-slate-400">—</span>;

    const allMatches = row.matchLog ?? [];
    const currentSeason = allMatches.reduce(
      (latest, match) => Math.max(latest, match.season),
      Number.NEGATIVE_INFINITY,
    );
    const allCurrentSeasonMatches = allMatches.filter(
      (match) => match.season === currentSeason,
    );
    const venue = formVenues[cellKey] ?? 'all';
    const selectedMatches = allCurrentSeasonMatches.filter((match) => {
      if (venue === 'all') return true;
      const teamIsHome =
        normalizeTeamForMatch(match.homeTeam) ===
        normalizeTeamForMatch(row.teamName);
      return venue === 'home' ? teamIsHome : !teamIsHome;
    });
    const selectedCounts = selectedMatches.reduce(
      (counts, match) => {
        const teamIsHome =
          normalizeTeamForMatch(match.homeTeam) ===
          normalizeTeamForMatch(row.teamName);
        const teamGoals = teamIsHome ? match.homeGoals : match.awayGoals;
        const opponentGoals = teamIsHome ? match.awayGoals : match.homeGoals;
        if (teamGoals > opponentGoals) counts.W += 1;
        else if (teamGoals < opponentGoals) counts.L += 1;
        else counts.D += 1;
        return counts;
      },
      { W: 0, D: 0, L: 0 },
    );
    const matches =
      venue === 'all'
        ? latestMatchesForRow(row)
        : allCurrentSeasonMatches
            .filter((match) => {
              const teamIsHome =
                normalizeTeamForMatch(match.homeTeam) ===
                normalizeTeamForMatch(row.teamName);
              return venue === 'home' ? teamIsHome : !teamIsHome;
            })
            .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
            .slice(0, 5);

    const setVenue = (next: FormVenue) =>
      setFormVenues((current) => ({ ...current, [cellKey]: next }));

    return (
      <>
        <div className="mb-2 flex gap-1">
          {(['all', 'home', 'away'] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setVenue(option)}
              className={`rounded border px-2 py-0.5 text-[10px] font-medium ${
                venue === option
                  ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                  : 'border-slate-300 text-slate-500'
              }`}
            >
              {option[0].toUpperCase() + option.slice(1)}
            </button>
          ))}
        </div>
        <div className="mb-2 text-[10px] font-medium">
          <span className={`text-qualify ${recordCountClass(selectedCounts, 'W')}`}>
            W:{selectedCounts.W}
          </span>{' '}
          <span className={`text-slate-500 ${recordCountClass(selectedCounts, 'D')}`}>
            D:{selectedCounts.D}
          </span>{' '}
          <span className={`text-fail ${recordCountClass(selectedCounts, 'L')}`}>
            L:{selectedCounts.L}
          </span>
        </div>
        {matches.length === 0 ? (
          <span className="text-slate-400">—</span>
        ) : (
        <div className="flex flex-col gap-0.5 text-xs text-slate-600">
          {matches.map((m) => {
            const teamIsHome =
              normalizeTeamForMatch(m.homeTeam) ===
              normalizeTeamForMatch(row.teamName);
            const teamGoals = teamIsHome ? m.homeGoals : m.awayGoals;
            const opponentGoals = teamIsHome ? m.awayGoals : m.homeGoals;
            const resultClass =
              teamGoals > opponentGoals
                ? 'text-qualify'
                : teamGoals < opponentGoals
                  ? 'text-fail'
                  : 'text-slate-600';
            return (
              <span
                key={`${m.date}-${m.homeTeam}-${m.awayTeam}`}
                className={resultClass}
              >
                <span className="mr-1 text-slate-400 italic">
                  {new Date(m.date).toLocaleDateString('en-GB', {
                    timeZone: 'Asia/Bangkok',
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  })}
                </span>
                {m.homeTeam} (Home){' '}
                <strong>{m.homeGoals}:{m.awayGoals}</strong>{' '}
                {m.awayTeam} (Away)
              </span>
            );
          })}
        </div>
        )}
        {allCurrentSeasonMatches.length > 5 && (
          <button
            type="button"
            onClick={() => {
              setFormModalRow(row);
              setFormModalCellKey(cellKey);
            }}
            className="mt-2 text-left text-xs font-semibold text-slate-600 underline"
          >
            More
          </button>
        )}
      </>
    );
  };

  return (
    <div className="space-y-2">
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => setShowFilters((visible) => !visible)}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700"
        >
          {showFilters ? 'Hide filters' : 'Show filters'}
        </button>
        <button
          type="button"
          onClick={() => setShowTable((v) => !v)}
          className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-700"
        >
          {showTable ? 'Hide Search results' : 'Show Search results'}
        </button>
      </div>

      {showTable && (
        <div className="max-h-[calc(100vh-18rem)] overflow-y-auto overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-[1900px] w-max border-collapse text-sm border border-slate-100">
            <thead className="sticky top-0 z-20 bg-slate-100">
          <tr className="bg-slate-100 text-left">
            <th
              rowSpan={2}
              style={{ position: 'sticky', left: 0, boxSizing: 'border-box', boxShadow: '1px 0 0 #e2e8f0' }}
              className="z-30 w-[220px] min-w-[220px] px-3 py-2 font-semibold border-l border-slate-100 first:border-l-0 bg-slate-100"
            >
              <SortHeader col="team" label="Team" />
            </th>
            <th
              rowSpan={2}
              style={{ position: 'sticky', left: 220, boxSizing: 'border-box', boxShadow: '1px 0 0 #e2e8f0' }}
              className="z-30 w-[180px] min-w-[180px] px-3 py-2 font-semibold whitespace-nowrap border-l border-slate-100 first:border-l-0 bg-slate-100"
            >
              <SortHeader col="next" label="Next match" />
            </th>
            <th
              rowSpan={2}
              style={{ position: 'sticky', left: 400, boxSizing: 'border-box', boxShadow: '1px 0 0 #e2e8f0' }}
              className="z-30 w-[240px] min-w-[240px] px-3 py-2 font-semibold border-l border-slate-100 first:border-l-0 bg-slate-100"
            >
              <SortHeader col="recommend" label={<>Recommend<br />(Latest/Season)</>} />
            </th>
            <th
              rowSpan={2}
              className="w-[420px] min-w-[420px] px-3 py-2 font-semibold border-l border-slate-100 first:border-l-0 bg-slate-100"
            >
              Head to head result
            </th>
            <th
              rowSpan={2}
              className="w-[420px] min-w-[420px] bg-slate-100 px-3 py-2 font-semibold border-l border-slate-100 first:border-l-0"
            >
              Team Form
            </th>
            <th
              rowSpan={2}
              className="w-[420px] min-w-[420px] bg-slate-100 px-3 py-2 font-semibold border-l border-slate-100 first:border-l-0"
            >
              Oppossing Form
            </th>
            {(() => {
              const firstHalf = [
                'score1H',
                'noScore1H',
                'cleanSheet1H',
                'noCleanSheet1H',
                'win1H',
                'loss1H',
              ] as const;
              const secondHalf = [
                'score2H',
                'noScore2H',
                'cleanSheet2H',
                'noCleanSheet2H',
                'win2H',
                'loss2H',
              ] as const;
              const fullTime = [
                'scoreBothH',
                'noScoreBothH',
                'cleanSheetBothH',
                'noCleanSheetBothH',
                'scoreFT',
                'noScoreFT',
                'cleanSheetFT',
                'noCleanSheetFT',
                'bttsYes',
                'bttsNo',
                'over25',
                'under25',
              ] as const;

              const groupFor = (keys: readonly string[]) =>
                DISPLAY_METRIC_KEYS.filter((k) => keys.includes(k)).length;

              const fhCount = groupFor(firstHalf as unknown as string[]);
              const shCount = groupFor(secondHalf as unknown as string[]);
              const ftCount = groupFor(fullTime as unknown as string[]);

              const elems: JSX.Element[] = [];
              if (fhCount > 0) {
                elems.push(
                  <th key="group-1h" colSpan={fhCount} className="px-2 py-2 text-center font-semibold border-l border-slate-100 first:border-l-0">
                    1st-half
                  </th>,
                );
              }
              if (shCount > 0) {
                elems.push(
                  <th key="group-2h" colSpan={shCount} className="px-2 py-2 text-center font-semibold border-l border-slate-100 first:border-l-0">
                    2nd-half
                  </th>,
                );
              }
              if (ftCount > 0) {
                elems.push(
                  <th key="group-ft" colSpan={ftCount} className="px-2 py-2 text-center font-semibold border-l border-slate-100 first:border-l-0">
                    Full-time
                  </th>,
                );
              }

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
          </tr>

          <tr className="bg-slate-100 text-left">
            {DISPLAY_METRIC_KEYS.map((k) => {
              const grouped = [
                'score1H',
                'noScore1H',
                'cleanSheet1H',
                'noCleanSheet1H',
                'win1H',
                'loss1H',
                'score2H',
                'noScore2H',
                'cleanSheet2H',
                'noCleanSheet2H',
                'win2H',
                'loss2H',
                'scoreFT',
                'noScoreFT',
                'cleanSheetFT',
                'noCleanSheetFT',
                'scoreBothH',
                'noScoreBothH',
                'cleanSheetBothH',
                'noCleanSheetBothH',
                'bttsYes',
                'bttsNo',
                'over25',
                'under25',
              ];
              if (!grouped.includes(k)) return null;
              return (
                <th key={k} className="min-w-[100px] px-2 py-2 font-semibold border-l border-slate-100 first:border-l-0">
                  <SortHeader col={k} label={displayMetricLabel(k)} />
                </th>
              );
            })}
          </tr>

          {showFilters && <tr className="bg-slate-50">
            <th
              style={{ position: 'sticky', left: 0, boxSizing: 'border-box', boxShadow: '1px 0 0 #e2e8f0' }}
              className="z-20 w-[220px] min-w-[220px] bg-slate-50 px-2 py-1 border-l border-slate-100 first:border-l-0"
            >
              <input
                value={filters.team}
                onChange={(e) => setFilters({ ...filters, team: e.target.value })}
                list="desktop-team-search-options"
                placeholder="search team or league…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
              <datalist id="desktop-team-search-options">
                {teamSearchOptions.map((leagueName) => (
                  <option key={leagueName} value={leagueName} />
                ))}
              </datalist>
            </th>
            <th
              style={{ position: 'sticky', left: 220, boxSizing: 'border-box', boxShadow: '1px 0 0 #e2e8f0' }}
              className="z-20 w-[180px] min-w-[180px] bg-slate-50 px-2 py-1 border-l border-slate-100 first:border-l-0"
            >
              <input
                value={filters.next}
                onChange={(e) => setFilters({ ...filters, next: e.target.value })}
                placeholder="opponent…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th
              style={{ position: 'sticky', left: 400, boxSizing: 'border-box', boxShadow: '1px 0 0 #e2e8f0' }}
              className="z-20 w-[240px] min-w-[240px] bg-slate-50 px-2 py-1 border-l border-slate-100 first:border-l-0"
            >
              <input
                value={filters.recommend}
                onChange={(e) => setFilters({ ...filters, recommend: e.target.value })}
                list="desktop-recommendation-options"
                placeholder="search or select metric…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
              <datalist id="desktop-recommendation-options">
                {DISPLAY_METRIC_KEYS.map((key) => (
                  <option key={key} value={displayMetricLabel(key)} />
                ))}
              </datalist>
            </th>
            <th
              className="w-[420px] min-w-[420px] bg-slate-50 px-2 py-1 border-l border-slate-100 first:border-l-0"
            >
              <input
                value={filters.h2h}
                onChange={(e) => setFilters({ ...filters, h2h: e.target.value })}
                placeholder="search result…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th
              className="w-[420px] min-w-[420px] bg-slate-50 px-2 py-1 border-l border-slate-100 first:border-l-0"
            >
              <input
                value={filters.form}
                onChange={(e) => setFilters({ ...filters, form: e.target.value })}
                placeholder="search form…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th
              className="w-[420px] min-w-[420px] bg-slate-50 px-2 py-1 border-l border-slate-100 first:border-l-0"
            >
              <input
                value={filters.opposingForm}
                onChange={(e) =>
                  setFilters({ ...filters, opposingForm: e.target.value })
                }
                placeholder="search form…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            {DISPLAY_METRIC_KEYS.map((k) => (
              <th key={k} className="bg-slate-50 px-1.5 py-1 border-l border-slate-100 first:border-l-0">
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
          </tr>}
        </thead>
        <tbody>
          {filtered.map((r) => {
            const leagueCountry = leagueCountryName(r.leagueId);
            const flagCode = countryFlagCode(leagueById(r.leagueId)?.country ?? '');
            const nextRound = formatRound(r.nextFixture?.round);
            const opponentRow = r.nextFixture
              ? allRows.find(
                  (row) =>
                    row.leagueId === r.leagueId &&
                    row.nextFixture?.fixtureId === r.nextFixture?.fixtureId &&
                    row.teamId !== r.teamId,
                ) ??
                allRows.find(
                  (row) =>
                    row.leagueId === r.leagueId &&
                    normalizeTeamForMatch(row.teamName) ===
                      normalizeTeamForMatch(r.nextFixture!.opponent),
                )
              : undefined;
            return (
            <tr
              key={`${r.leagueId}-${r.teamId}-${r.nextFixture?.phase ?? 'main'}`}
              className="border-t border-slate-100"
            >
              <td
                style={{ position: 'sticky', left: 0, boxSizing: 'border-box', boxShadow: '1px 0 0 #e2e8f0' }}
                className="z-10 w-[220px] min-w-[220px] bg-white px-3 py-2 align-top font-medium"
              >
                <div className="flex flex-col gap-0.5">
                  <div className="flex flex-col gap-1">
                    <span className="min-w-0">
                      {formatTeamWithRank(r.teamName, r.teamRank)}
                    </span>
                    {(() => {
                      const counts = teamRecordCounts(r);
                      return (
                        <span className="text-[10px] font-medium">
                          <span className={`text-qualify ${recordCountClass(counts, 'W')}`}>W:{counts.W}</span>{' '}
                          <span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>D:{counts.D}</span>{' '}
                          <span className={`text-fail ${recordCountClass(counts, 'L')}`}>L:{counts.L}</span>
                        </span>
                      );
                    })()}
                    <span className="text-[10px] font-normal text-slate-500">
                      <FormBadges form={r.form} />
                    </span>
                  </div>
                  {r.nextFixture && (
                    <span className="text-[10px] font-normal tracking-wide text-slate-500">
                      ({r.nextFixture.home ? 'home' : 'away'})
                    </span>
                  )}
                </div>
                <span className="text-xs font-normal text-slate-400">
                  ({r.leagueName}
                  {flagCode && (
                    <>
                      <img
                        src={`https://flagcdn.com/16x12/${flagCode}.png`}
                        alt=""
                        className="ml-1 inline-block h-4 w-5 align-middle drop-shadow-sm"
                      />
                      {leagueCountry && (
                        <span className="ml-1 align-middle text-[11px] font-medium text-slate-400">
                          {leagueCountry}
                        </span>
                      )}
                    </>
                  )}
                  )
                </span>
              </td>
              <td
                style={{ position: 'sticky', left: 220, boxSizing: 'border-box', boxShadow: '1px 0 0 #e2e8f0' }}
                className="z-10 w-[180px] min-w-[180px] px-3 py-2 align-top bg-white"
              >
                {r.nextFixture ? (
                  <div className="flex flex-col leading-tight">
                    <span className="text-slate-700">
                      vs {formatTeamWithRank(
                        r.nextFixture.opponent,
                        r.nextFixture.opponentRank,
                      )}
                    </span>
                    {opponentRow && (
                      <>
                        {(() => {
                          const counts = teamRecordCounts(opponentRow);
                          return (
                        <span className="text-[10px] font-medium">
                          <span className={`text-qualify ${recordCountClass(counts, 'W')}`}>W:{counts.W}</span>{' '}
                          <span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>D:{counts.D}</span>{' '}
                          <span className={`text-fail ${recordCountClass(counts, 'L')}`}>L:{counts.L}</span>
                        </span>
                          );
                        })()}
                        <span className="text-[10px] font-normal text-slate-500">
                          <FormBadges form={opponentRow.form} />
                        </span>
                      </>
                    )}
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
              <td
                style={{ position: 'sticky', left: 400, boxSizing: 'border-box', boxShadow: '1px 0 0 #e2e8f0' }}
                className="z-10 w-[240px] min-w-[240px] px-3 py-2 align-top bg-white"
              >
                {(() => {
                  const recommended = recommendedDisplayMetrics(r, criteria).map((k) => {
                    const latestStat = displayMetricStat(r, k, criteria);
                    const seasonStat = seasonStatFor(r, k, criteria);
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
              <td
                className="w-[420px] min-w-[420px] bg-white px-3 py-2 align-top border-l border-slate-100 first:border-l-0"
              >
                {(() => {
                  const meetings = previousMeetingsForRow(r);
                  return meetings.length > 0 ? (
                    <div className="flex flex-col gap-0.5 text-xs text-slate-600">
                      {meetings.map((m) => (
                        <span
                          key={`${m.date}-${m.homeTeam}-${m.awayTeam}`}
                          className={
                            m.homeTeam === r.teamName
                              ? m.homeGoals > m.awayGoals
                                ? 'text-qualify'
                                : m.homeGoals < m.awayGoals
                                  ? 'text-fail'
                                  : 'text-slate-600'
                              : m.awayTeam === r.teamName
                                ? m.awayGoals > m.homeGoals
                                  ? 'text-qualify'
                                  : m.awayGoals < m.homeGoals
                                    ? 'text-fail'
                                    : 'text-slate-600'
                                : 'text-slate-600'
                          }
                        >
                          <span className="mr-1 text-slate-400 italic">
                            {new Date(m.date).toLocaleDateString('en-GB', {
                              timeZone: 'Asia/Bangkok',
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </span>
                          {m.homeTeam} (Home){' '}
                          <strong>{m.homeGoals}:{m.awayGoals}</strong>{' '}
                          {m.awayTeam} (Away)
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-slate-400">—</span>
                  );
                })()}
              </td>
              <td
                className="w-[420px] min-w-[420px] bg-white px-3 py-2 align-top border-l border-slate-100 first:border-l-0"
              >
                <FormHistory row={r} cellKey={`team-${r.leagueId}-${r.teamId}`} />
              </td>
              <td
                className="w-[420px] min-w-[420px] bg-white px-3 py-2 align-top border-l border-slate-100 first:border-l-0"
              >
                <FormHistory
                  row={opponentRow}
                  cellKey={`opponent-${r.leagueId}-${r.teamId}`}
                />
              </td>
              {DISPLAY_METRIC_KEYS.map((k) => {
                const stat = displayMetricStat(r, k, criteria);
                const seasonStat = seasonStatFor(r, k, criteria);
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
            </tr>
            );
          })}
          {filtered.length === 0 && (
            <tr>
              <td
                colSpan={6 + DISPLAY_METRIC_KEYS.length}
                className="px-4 py-8 text-center text-slate-400"
              >
                No teams match the current filters.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
    )}
    {formModalRow && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        role="presentation"
        onClick={() => {
          setFormModalRow(null);
          setFormModalCellKey(null);
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="form-history-title"
          className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-xl"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-4 border-b border-slate-200 p-4">
            <div>
              <h2 id="form-history-title" className="font-semibold text-slate-800">
                {formModalRow.teamName} — Form
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Completed current-season matches, newest first
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setFormModalRow(null);
                setFormModalCellKey(null);
              }}
              className="rounded border border-slate-300 px-2 py-1 text-sm text-slate-700"
              aria-label="Close form history"
            >
              Close
            </button>
          </div>
          <div className="overflow-y-auto p-4">
            {(() => {
              const cellKey = formModalCellKey ?? `modal-${formModalRow.teamId}`;
              const venue = formVenues[cellKey] ?? 'all';
              const seasonMatches = (formModalRow.matchLog ?? []).filter((match) => {
                const season = Math.max(
                  ...(formModalRow.matchLog ?? []).map((item) => item.season),
                  Number.NEGATIVE_INFINITY,
                );
                return match.season === season;
              });
              const selectedMatches = seasonMatches.filter((match) => {
                if (venue === 'all') return true;
                const teamIsHome =
                  normalizeTeamForMatch(match.homeTeam) ===
                  normalizeTeamForMatch(formModalRow.teamName);
                return venue === 'home' ? teamIsHome : !teamIsHome;
              });
              const counts = selectedMatches.reduce(
                (result, match) => {
                  const teamIsHome =
                    normalizeTeamForMatch(match.homeTeam) ===
                    normalizeTeamForMatch(formModalRow.teamName);
                  const teamGoals = teamIsHome ? match.homeGoals : match.awayGoals;
                  const opponentGoals = teamIsHome ? match.awayGoals : match.homeGoals;
                  if (teamGoals > opponentGoals) result.W += 1;
                  else if (teamGoals < opponentGoals) result.L += 1;
                  else result.D += 1;
                  return result;
                },
                { W: 0, D: 0, L: 0 },
              );
              return (
                <div className="mb-3">
                  <div className="flex gap-1">
                    {(['all', 'home', 'away'] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        onClick={() =>
                          setFormVenues((current) => ({
                            ...current,
                            [cellKey]: option,
                          }))
                        }
                        className={`rounded border px-2 py-0.5 text-xs font-medium ${
                          venue === option
                            ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                            : 'border-slate-300 text-slate-500'
                        }`}
                      >
                        {option[0].toUpperCase() + option.slice(1)}
                      </button>
                    ))}
                  </div>
                  <div className="mt-2 text-xs font-medium">
                    <span className={`text-qualify ${recordCountClass(counts, 'W')}`}>
                      W:{counts.W}
                    </span>{' '}
                    <span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>
                      D:{counts.D}
                    </span>{' '}
                    <span className={`text-fail ${recordCountClass(counts, 'L')}`}>
                      L:{counts.L}
                    </span>
                  </div>
                </div>
              );
            })()}
            <div className="flex flex-col gap-1 text-xs text-slate-600">
              {(() => {
                const matches = formModalRow.matchLog ?? [];
                const season = matches.reduce(
                  (latest, match) => Math.max(latest, match.season),
                  Number.NEGATIVE_INFINITY,
                );
                const cellKey =
                  formModalCellKey ?? `modal-${formModalRow.teamId}`;
                const venue = formVenues[cellKey] ?? 'all';
                return matches
                  .filter(
                    (match) =>
                      match.season === season &&
                      (venue === 'all' ||
                        (venue === 'home'
                          ? normalizeTeamForMatch(match.homeTeam) ===
                            normalizeTeamForMatch(formModalRow.teamName)
                          : normalizeTeamForMatch(match.awayTeam) ===
                            normalizeTeamForMatch(formModalRow.teamName))),
                  )
                  .sort(
                    (a, b) =>
                      new Date(b.date).getTime() - new Date(a.date).getTime(),
                  )
                  .map((match) => {
                    const teamIsHome =
                      normalizeTeamForMatch(match.homeTeam) ===
                      normalizeTeamForMatch(formModalRow.teamName);
                    const teamGoals = teamIsHome
                      ? match.homeGoals
                      : match.awayGoals;
                    const opponentGoals = teamIsHome
                      ? match.awayGoals
                      : match.homeGoals;
                    const resultClass =
                      teamGoals > opponentGoals
                        ? 'text-qualify'
                        : teamGoals < opponentGoals
                          ? 'text-fail'
                          : 'text-slate-600';
                    return (
                      <div
                        key={`${match.fixtureId}-${match.date}`}
                        className={`flex gap-3 py-1 ${resultClass}`}
                      >
                        <span className="shrink-0 italic text-slate-400">
                          {new Date(match.date).toLocaleDateString('en-GB', {
                            timeZone: 'Asia/Bangkok',
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </span>
                        <span>
                          {match.homeTeam} (Home){' '}
                          <strong>
                            {match.homeGoals}:{match.awayGoals}
                          </strong>{' '}
                          {match.awayTeam} (Away)
                        </span>
                      </div>
                    );
                  });
              })()}
            </div>
          </div>
        </div>
      </div>
    )}
  </div>
  );
}
