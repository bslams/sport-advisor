import { useMemo, useState } from 'react';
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
  aggregateMetric,
  getMetricStat,
  metricQualifies,
  MIN_RELIABLE_SAMPLE,
} from '../../shared/stats';
import {
  leagueCountryName,
  previousMeetingsForRow,
} from '../lib/headToHead';
import {
  COMBINED_METRIC_KEYS,
  HALF_COMPARISON_KEYS,
  DISPLAY_METRIC_KEYS,
  displayMetricLabel,
  displayMetricStat,
  emptyResultsFilters,
  filterAndSortResults,
  normalizeTeamForMatch,
  recommendedDisplayMetrics,
  ResultsFilters,
  ResultsSortColumn,
} from '../lib/resultsView';
import type { DisplayMetricKey } from '../lib/resultsView';
import {
  FormBadges,
  recordCountClass,
  recordCountsForMatches,
  teamRecordCounts,
} from './FormBadges';
import { StreakDots } from './StreakDots';

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
}

interface MetricGroup {
  label: string;
  keys: DisplayMetricKey[];
}

const MOBILE_METRIC_GROUPS: MetricGroup[] = [
  {
    label: '1st half',
    keys: [
      'score1H',
      'noScore1H',
      'cleanSheet1H',
      'noCleanSheet1H',
      'win1H',
      'loss1H',
    ],
  },
  {
    label: '2nd half',
    keys: [
      'score2H',
      'noScore2H',
      'cleanSheet2H',
      'noCleanSheet2H',
      'win2H',
      'loss2H',
    ],
  },
  {
    label: 'Full-time',
    keys: ['scoreFT', 'noScoreFT', 'cleanSheetFT', 'noCleanSheetFT'],
  },
  {
    label: 'Both halves',
    keys: COMBINED_METRIC_KEYS,
  },
  {
    label: 'BTTS and goals',
    keys: ['bttsYes', 'bttsNo', 'over25', 'under25'],
  },
];

const mobileInputClass =
  'min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-100';

function formatMatchDate(date: string, withTime = true): string {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleString('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: 'short',
    ...(withTime
      ? { hour: '2-digit', minute: '2-digit' }
      : {}),
  });
}

function allMatchesForRow(row: TeamStatRow) {
  const matches = row.matchLog ?? [];
  const currentSeason = matches.reduce(
    (latest, match) => Math.max(latest, match.season),
    Number.NEGATIVE_INFINITY,
  );

  return matches
    .filter((match) => match.season === currentSeason)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .map((match) => ({
      date: match.date,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      homeGoals: match.homeGoals,
      awayGoals: match.awayGoals,
    }));
}

function seasonStatFor(
  row: TeamStatRow,
  key: DisplayMetricKey,
  criteria: ScanCriteria,
) {
  return [...COMBINED_METRIC_KEYS, ...HALF_COMPARISON_KEYS].includes(
    key as (typeof COMBINED_METRIC_KEYS)[number],
  )
    ? displayMetricStat(row, key, { ...criteria, lastN: NaN })
    : getMetricStat(row.season, key as MetricKey);
}

function MetricStatRow({
  row,
  metricKey,
  criteria,
}: {
  row: TeamStatRow;
  metricKey: DisplayMetricKey;
  criteria: ScanCriteria;
}) {
  const stat = displayMetricStat(row, metricKey, criteria);
  const seasonStat = seasonStatFor(row, metricKey, criteria);
  const calculatedSeasonStat = aggregateMetric(
    seasonStat.history,
    seasonStat.impliedPercent,
  );
  const thinData =
    stat.percent !== null && stat.sampleSize < MIN_RELIABLE_SAMPLE;
  const qualifies = metricQualifies(stat, criteria.threshold);
  const showSeasonStat =
    stat.percent !== null &&
    calculatedSeasonStat.percent !== null &&
    Number.isFinite(criteria.lastN);

  return (
    <div className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
      <span className="min-w-0 pr-2 text-sm text-slate-700">
        {displayMetricLabel(metricKey)}
      </span>
      <span className="shrink-0 text-right">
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
          <span className="block text-xs text-slate-500">
            Season: {calculatedSeasonStat.percent}%
          </span>
        )}
        <span className="mt-1 block">
          <StreakDots latest5={stat.latest5} />
        </span>
      </span>
    </div>
  );
}

function FormHistoryDetails({
  title,
  row,
}: {
  title: string;
  row?: TeamStatRow;
}) {
  const [venue, setVenue] = useState<'all' | 'home' | 'away'>('all');
  const allMatches = row ? allMatchesForRow(row) : [];
  const formMatches = row
    ? allMatches.filter((match) => {
        if (venue === 'all') return true;
        const teamIsHome =
          normalizeTeamForMatch(match.homeTeam) ===
          normalizeTeamForMatch(row.teamName);
        return venue === 'home' ? teamIsHome : !teamIsHome;
      })
    : [];
  const counts = row
    ? recordCountsForMatches(formMatches, row.teamName)
    : { W: 0, D: 0, L: 0 };

  return (
    <details className="mt-4 rounded-xl border border-slate-200">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-semibold text-slate-700 [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <span className="text-xs font-normal text-slate-400">
          {formMatches.length} found
        </span>
      </summary>
      <div className="p-3">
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
        <div className="mb-2 text-xs font-medium">
          <span className={`text-qualify ${recordCountClass(counts, 'W')}`}>W:{counts.W}</span>{' '}
          <span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>D:{counts.D}</span>{' '}
          <span className={`text-fail ${recordCountClass(counts, 'L')}`}>L:{counts.L}</span>
        </div>
        {formMatches.length > 0 ? (
          <ul className="space-y-1">
            {formMatches.map((match) => {
              const teamIsHome =
                row && normalizeTeamForMatch(match.homeTeam) ===
                  normalizeTeamForMatch(row.teamName);
              const teamGoals = teamIsHome ? match.homeGoals : match.awayGoals;
              const opponentGoals = teamIsHome ? match.awayGoals : match.homeGoals;
              const resultClass =
                teamGoals > opponentGoals
                  ? 'text-qualify'
                  : teamGoals < opponentGoals
                    ? 'text-fail'
                    : 'text-slate-500';
              return (
                <li
                  key={`${match.date}-${match.homeTeam}-${match.awayTeam}`}
                  className="flex items-start gap-2 py-0.5 text-xs"
                >
                  <time
                    dateTime={match.date}
                    className="shrink-0 italic text-slate-400"
                  >
                    {formatMatchDate(match.date, false)}
                  </time>
                  <span className={`min-w-0 break-words text-right ${resultClass}`}>
                    {match.homeTeam}{' '}
                    <strong>{match.homeGoals}:{match.awayGoals}</strong>{' '}
                    {match.awayTeam}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-slate-400">No form matches found.</p>
        )}
      </div>
    </details>
  );
}

function ResultsCard({
  row,
  criteria,
  allRows,
}: {
  row: TeamStatRow;
  criteria: ScanCriteria;
  allRows: TeamStatRow[];
}) {
  const leagueCountry = leagueCountryName(row.leagueId);
  const flagCode = countryFlagCode(leagueById(row.leagueId)?.country ?? '');
  const nextRound = formatRound(row.nextFixture?.round);
  const recommended = recommendedDisplayMetrics(row, criteria);
  const headToHead = previousMeetingsForRow(row);
  const opponentRow = row.nextFixture
    ? allRows.find(
        (candidate) =>
          candidate.leagueId === row.leagueId &&
          candidate.nextFixture?.fixtureId === row.nextFixture?.fixtureId &&
          candidate.teamId !== row.teamId,
      ) ??
      allRows.find(
        (candidate) =>
          candidate.leagueId === row.leagueId &&
          normalizeTeamForMatch(candidate.teamName) ===
            normalizeTeamForMatch(row.nextFixture!.opponent),
      )
    : undefined;
  const [showDetails, setShowDetails] = useState(true);

  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1 text-xs font-medium text-slate-500">
            <span className="truncate">{row.leagueName}</span>
            {flagCode && (
              <>
                <img
                  src={`https://flagcdn.com/16x12/${flagCode}.png`}
                  alt=""
                  className="h-4 w-5 shrink-0 drop-shadow-sm"
                />
                {leagueCountry && (
                  <span className="text-[11px] font-medium text-slate-400">{leagueCountry}</span>
                )}
              </>
            )}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h3 className="break-words text-lg font-semibold text-slate-900">
              {formatTeamWithRank(row.teamName, row.teamRank)}
            </h3>
            {(() => {
              const counts = teamRecordCounts(row);
              return (
                <span className="text-xs font-medium">
                  <span className={`text-qualify ${recordCountClass(counts, 'W')}`}>W:{counts.W}</span>{' '}
                  <span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>D:{counts.D}</span>{' '}
                  <span className={`text-fail ${recordCountClass(counts, 'L')}`}>L:{counts.L}</span>
                </span>
              );
            })()}
            <FormBadges form={row.form} />
            {row.nextFixture && (
              <span className="text-[10px] font-semibold tracking-wide text-slate-500">
                ({row.nextFixture.home ? 'home' : 'away'})
              </span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
            Qualifies
          </span>
          <button
            type="button"
            onClick={() => setShowDetails((visible) => !visible)}
            className="min-h-9 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700"
            aria-expanded={showDetails}
          >
            {showDetails ? 'Hide details' : 'Show details'}
          </button>
        </div>
      </div>

      <div hidden={!showDetails}>
      <div className="mt-4 rounded-xl border border-slate-200 bg-transparent p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Next match
        </p>
        {row.nextFixture ? (
          <div className="mt-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="break-words text-sm font-medium text-slate-800">
                vs {formatTeamWithRank(
                  row.nextFixture.opponent,
                  row.nextFixture.opponentRank,
                )}
              </p>
              {opponentRow && (
                <>
                  {(() => {
                    const counts = teamRecordCounts(opponentRow);
                    return (
                  <span className="text-xs font-medium">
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
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {formatMatchDate(row.nextFixture.date)}
              {nextRound ? ` · round ${nextRound}` : ''}
            </p>
          </div>
        ) : (
          <p className="mt-1 text-sm text-slate-400">No upcoming fixture</p>
        )}
      </div>

      <div className="mt-4 rounded-xl border border-slate-200 bg-transparent p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Recommend
        </p>
        {recommended.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {recommended.map((key) => {
              const latestStat = displayMetricStat(row, key, criteria);
              const seasonStat = seasonStatFor(row, key, criteria);
              return (
                <div
                  key={key}
                  className="min-w-0 max-w-full flex-none rounded-lg bg-slate-50 px-3 py-2"
                >
                  <p className="whitespace-nowrap text-sm font-semibold text-qualify">
                    {displayMetricLabel(key)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Latest {latestStat.percent}% · Season {seasonStat.percent ?? '—'}%
                    {latestStat.impliedPercent !== null
                      ? ` · Market ${latestStat.impliedPercent}%`
                      : ''}
                  </p>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="mt-2 text-sm text-slate-400">—</p>
        )}
      </div>

          <FormHistoryDetails title={`${row.teamName} Form`} row={row} />
          <FormHistoryDetails
            title={opponentRow ? `${opponentRow.teamName} Form` : 'Opposing Form'}
            row={opponentRow}
          />

          <details className="mt-4 rounded-xl border border-slate-200">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-semibold text-slate-700 [&::-webkit-details-marker]:hidden">
              <span>Head to head</span>
              <span className="text-xs font-normal text-slate-400">
                {headToHead.length} found
              </span>
            </summary>
            <div className="p-3">
              {headToHead.length > 0 ? (
                <ul className="space-y-1">
                  {headToHead.map((meeting) => {
                    const won =
                      normalizeTeamForMatch(meeting.homeTeam) ===
                      normalizeTeamForMatch(row.teamName)
                        ? meeting.homeGoals > meeting.awayGoals
                        : meeting.awayGoals > meeting.homeGoals;
                    const lost =
                      normalizeTeamForMatch(meeting.homeTeam) ===
                      normalizeTeamForMatch(row.teamName)
                        ? meeting.homeGoals < meeting.awayGoals
                        : meeting.awayGoals < meeting.homeGoals;
                    return (
                      <li
                        key={`${meeting.date}-${meeting.homeTeam}-${meeting.awayTeam}`}
                        className="flex items-start gap-2 py-0.5 text-slate-600"
                      >
                        <time
                          dateTime={meeting.date}
                          className="shrink-0 text-xs italic text-slate-400"
                        >
                          {formatMatchDate(meeting.date, false)}
                        </time>
                        <span className={`min-w-0 break-words text-right text-xs ${
                          won ? 'text-qualify' : lost ? 'text-fail' : 'text-slate-500'
                        }`}>
                          {meeting.homeTeam}{' '}
                          <strong>{meeting.homeGoals}:{meeting.awayGoals}</strong>{' '}
                          {meeting.awayTeam}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-sm text-slate-400">No previous meetings found.</p>
              )}
            </div>
          </details>

      <details className="mt-4 rounded-xl border border-slate-200">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-semibold text-slate-700 [&::-webkit-details-marker]:hidden">
          <span>All statistics</span>
          <span className="text-xs font-normal text-slate-400">
            {DISPLAY_METRIC_KEYS.length} metrics
          </span>
        </summary>
        <div className="space-y-4 border-t border-slate-100 p-3">
          {MOBILE_METRIC_GROUPS.map((group) => (
            <section key={group.label}>
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                {group.label}
              </h4>
              <div className="divide-y divide-slate-100">
                {group.keys.map((key) => (
                  <MetricStatRow
                    key={key}
                    row={row}
                    metricKey={key}
                    criteria={criteria}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </details>
      </div>
    </article>
  );
}

export function MobileResultsCards({
  rows,
  criteria,
  allRows = rows,
}: Props) {
  const [filters, setFilters] = useState<ResultsFilters>(emptyResultsFilters);
  const [sortColumn, setSortColumn] = useState<ResultsSortColumn>('next');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [showFilters, setShowFilters] = useState(false);

  const filtered = useMemo(
    () => filterAndSortResults(rows, criteria, filters, sortColumn, sortDir),
    [rows, criteria, filters, sortColumn, sortDir],
  );
  const teamSearchOptions = useMemo(
    () =>
      [...new Set(rows.map((row) => row.leagueName).filter(Boolean))].sort(
        (a, b) => a.localeCompare(b),
      ),
    [rows],
  );

  const updateMetricFilter = (key: DisplayMetricKey, value: string) =>
    setFilters({
      ...filters,
      metrics: { ...filters.metrics, [key]: value },
    });

  return (
    <section id="mobile-results" aria-labelledby="mobile-results-heading">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="mobile-results-heading"
              className="font-semibold text-slate-800"
            >
              Qualifying teams
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Showing {filtered.length} of {rows.length} team
              {rows.length === 1 ? '' : 's'}.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setFilters(emptyResultsFilters())}
              className="min-h-11 rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700"
            >
              Clear filters
            </button>
            <button
              type="button"
              onClick={() => setShowFilters((visible) => !visible)}
              className="min-h-11 rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700"
            >
              {showFilters ? 'Hide filters' : 'Show filters'}
            </button>
          </div>
        </div>

        <div hidden={!showFilters}>
          <div className="mt-4 grid gap-3">
          <label>
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Team or league
            </span>
            <input
              value={filters.team}
              onChange={(event) =>
                setFilters({ ...filters, team: event.currentTarget.value })
              }
              list="mobile-team-search-options"
              placeholder="Search or select team or league"
              className={`mt-1 ${mobileInputClass}`}
            />
            <datalist id="mobile-team-search-options">
              {teamSearchOptions.map((leagueName) => (
                <option key={leagueName} value={leagueName} />
              ))}
            </datalist>
          </label>
          <label>
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Head to head
            </span>
            <input
              value={filters.h2h}
              onChange={(event) =>
                setFilters({
                  ...filters,
                  h2h: event.currentTarget.value,
                })
              }
              placeholder="Search previous result"
              className={`mt-1 ${mobileInputClass}`}
            />
          </label>
          <label>
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Opponent
            </span>
            <input
              value={filters.next}
              onChange={(event) =>
                setFilters({ ...filters, next: event.currentTarget.value })
              }
              placeholder="Search opponent"
              className={`mt-1 ${mobileInputClass}`}
            />
          </label>
          <label>
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Recommendation
            </span>
            <input
              value={filters.recommend}
              onChange={(event) =>
                setFilters({
                  ...filters,
                  recommend: event.currentTarget.value,
                })
              }
              list="mobile-recommendation-options"
              placeholder="Search or select metric"
              className={`mt-1 ${mobileInputClass}`}
            />
            <datalist id="mobile-recommendation-options">
              {DISPLAY_METRIC_KEYS.map((key) => (
                <option key={key} value={displayMetricLabel(key)} />
              ))}
            </datalist>
          </label>
          <div className="grid grid-cols-[1fr_auto] items-end gap-3">
            <label className="min-w-0">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Sort by
              </span>
              <select
                value={sortColumn}
                onChange={(event) =>
                  setSortColumn(event.currentTarget.value as ResultsSortColumn)
                }
                className={`mt-1 ${mobileInputClass}`}
              >
                <option value="next">Next match</option>
                <option value="team">Team</option>
                <option value="form">Form</option>
                <option value="recommend">Recommendations</option>
                {DISPLAY_METRIC_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {displayMetricLabel(key)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() =>
                setSortDir((direction) =>
                  direction === 'asc' ? 'desc' : 'asc',
                )
              }
              aria-label={`Sort ${sortDir === 'asc' ? 'descending' : 'ascending'}`}
              className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              {sortDir === 'asc' ? '↑' : '↓'}
            </button>
          </div>
          </div>

          <details className="mt-4 rounded-xl border border-slate-200">
            <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm font-medium text-slate-700 [&::-webkit-details-marker]:hidden">
              <span>Metric minimum filters</span>
              <span className="text-xs text-slate-400">Optional</span>
            </summary>
            <div className="grid grid-cols-2 gap-3 border-t border-slate-100 p-3">
              {DISPLAY_METRIC_KEYS.map((key) => (
                <label key={key} className="min-w-0">
                  <span className="block min-h-9 text-xs leading-4 text-slate-600">
                    {displayMetricLabel(key)}
                  </span>
                  <input
                    value={filters.metrics[key]}
                    onChange={(event) =>
                      updateMetricFilter(key, event.currentTarget.value)
                    }
                    placeholder="min %"
                    inputMode="numeric"
                    className={`mt-1 ${mobileInputClass}`}
                  />
                </label>
              ))}
            </div>
          </details>
        </div>
      </div>

      {filtered.length > 0 ? (
        <div className="mt-4 space-y-3">
          {filtered.map((row) => (
            <ResultsCard
              key={`${row.leagueId}-${row.teamId}-${row.nextFixture?.phase ?? 'main'}`}
              row={row}
              criteria={criteria}
              allRows={allRows}
            />
          ))}
        </div>
      ) : (
        <div className="mt-4 rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-400">
          No teams match the current filters.
        </div>
      )}
    </section>
  );
}
