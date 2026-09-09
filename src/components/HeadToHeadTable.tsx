import { useMemo, useState } from 'react';
import { ScanCriteria, TeamStatRow } from '../../shared/types';
import {
  countryFlagCode,
  formatRound,
  formatTeamWithRank,
  leagueById,
} from '../../shared/leagues';
import {
  buildHeadToHeadRows,
  headToHeadSearchText,
  leagueCountryName,
} from '../lib/headToHead';
import {
  DISPLAY_METRIC_KEYS,
  HALF_COMPARISON_KEYS,
  displayMetricLabel,
  displayMetricStat,
} from '../lib/resultsView';
import {
  FormBadges,
  recordCountClass,
  recordCountsForMatches,
  teamRecordCounts,
} from './FormBadges';

function currentSeasonFormMatches(row: TeamStatRow) {
  const matches = row.matchLog ?? [];
  const currentSeason = matches.reduce(
    (latest, match) => Math.max(latest, match.season),
    Number.NEGATIVE_INFINITY,
  );
  return matches
    .filter(
      (match) =>
        match.season === currentSeason &&
        (match.homeTeam === row.teamName || match.awayTeam === row.teamName),
    )
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
  daysAhead?: number;
  scope?: 'latest' | 'season';
  from?: Date;
  showAllMatchesOfDay?: boolean;
}

/**
 * Finds fixtures where BOTH opposing teams appear as separate rows in the
 * current results (i.e. they play each other, "overlapping" between two
 * rows) and shows only the metrics they're BOTH independently recommended
 * for — a stronger signal than either team's recommendation alone. Rows are
 * grouped by nextFixture.fixtureId (exact match id) rather than opponent
 * name, so it can't be fooled by two different fixtures sharing a name.
 */
export function HeadToHeadTable({
  rows,
  criteria,
  allRows,
  daysAhead = 7,
  scope = 'latest',
  from,
  showAllMatchesOfDay = false,
}: Props) {
  type FormVenue = 'all' | 'home' | 'away';
  const [showTable, setShowTable] = useState(true);
  const [formModalTeam, setFormModalTeam] = useState<TeamStatRow | null>(null);
  const [formVenues, setFormVenues] = useState<Record<number, FormVenue>>({});
  const [formModalVenue, setFormModalVenue] = useState<FormVenue>('all');
  const [filters, setFilters] = useState({
    league: '',
    next: '',
    recommend: '',
    h2h: '',
    homeForm: '',
    awayForm: '',
  });

  const formSearchText = (team: TeamStatRow) =>
    currentSeasonFormMatches(team)
      .flatMap((match) => {
        const teamIsHome = match.homeTeam === team.teamName;
        const teamGoals = teamIsHome ? match.homeGoals : match.awayGoals;
        const opponentGoals = teamIsHome ? match.awayGoals : match.homeGoals;
        const outcome =
          teamGoals > opponentGoals ? 'win W' : teamGoals < opponentGoals ? 'loss L' : 'draw D';
        return [
          new Date(match.date).toLocaleDateString('en-GB', {
            timeZone: 'Asia/Bangkok',
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          }),
          match.date,
          match.homeTeam,
          match.awayTeam,
          match.homeGoals,
          match.awayGoals,
          `${match.homeGoals}:${match.awayGoals}`,
          outcome,
        ];
      })
      .join(' ')
      .toLowerCase();

  const pairs = useMemo(
    () =>
      buildHeadToHeadRows({
        rows,
        criteria,
        allRows,
        daysAhead,
        scope,
        from,
        showAllMatchesOfDay,
      }),
    [rows, allRows, criteria, daysAhead, scope, from, showAllMatchesOfDay],
  );

  const filteredPairs = useMemo(() => {
    const textMatches = (text: string, query: string) =>
      !query || text.toLowerCase().includes(query.toLowerCase());

    return pairs.filter((pair) => {
      const searchText = headToHeadSearchText(pair);
      return (
        textMatches(searchText.league, filters.league) &&
        textMatches(searchText.next, filters.next) &&
        textMatches(searchText.recommend, filters.recommend) &&
        textMatches(searchText.h2h, filters.h2h) &&
        formSearchText(pair.home).includes(filters.homeForm.toLowerCase()) &&
        formSearchText(pair.away).includes(filters.awayForm.toLowerCase())
      );
    });
  }, [pairs, filters]);
  const leagueSearchOptions = useMemo(
    () =>
      [...new Set(pairs.map((pair) => pair.leagueName).filter(Boolean))].sort(
        (a, b) => a.localeCompare(b),
      ),
    [pairs],
  );

  const headingId =
    scope === 'season' ? 'head-to-head-season' : 'head-to-head-latest';
  const title =
    scope === 'season'
      ? 'Head to head: shared recommendations (full current season)'
      : 'Head to head: shared recommendations';
  const description =
    scope === 'season'
      ? 'Fixtures where both opposing teams independently qualify for the same metric using all current-season matches.'
      : 'Fixtures where both opposing teams independently qualify for the same metric.';

  const recommendationLabel = (
    label: string,
    pair: (typeof filteredPairs)[number],
  ) => {
    const directionalMatch = label.match(/^(.*) \((home|away)\)$/);
    const metricLabel = directionalMatch?.[1] ?? label;
    const metricKey = [...DISPLAY_METRIC_KEYS, ...HALF_COMPARISON_KEYS].find(
      (key) => displayMetricLabel(key) === metricLabel,
    );
    if (!metricKey) return <span>{label}</span>;

    const formatPercent = (percent: number | null) =>
      percent === null ? '—' : `${percent}%`;
    const formatTeamPercent = (team: TeamStatRow) => {
      const latest = displayMetricStat(team, metricKey, criteria).percent;
      const season = displayMetricStat(team, metricKey, {
        ...criteria,
        lastN: NaN,
      }).percent;
      return `${formatPercent(latest)}: ${formatPercent(season)}`;
    };

    if (directionalMatch) {
      const team = directionalMatch[2] === 'home' ? pair.home : pair.away;
      return (
        <>
          <span>{label}</span>{' '}
          <span className="font-normal text-slate-500">
            ({formatTeamPercent(team)})
          </span>
        </>
      );
    }

    return (
      <>
        <span>{label}</span>{' '}
        <span className="font-normal text-slate-500">
          (H:{formatTeamPercent(pair.home)} / A:{formatTeamPercent(pair.away)})
        </span>
      </>
    );
  };

  const groupRecommendationLabels = (labels: string[]) => {
    const shared = labels.filter(
      (label) => !label.endsWith(' (home)') && !label.endsWith(' (away)'),
    );
    const home = labels.filter(
      (label) => label.endsWith(' (home)') && !shared.includes(label.replace(' (home)', '')),
    );
    const away = labels.filter(
      (label) => label.endsWith(' (away)') && !shared.includes(label.replace(' (away)', '')),
    );
    return { shared, home, away };
  };

  return (
    <section
      aria-labelledby={headingId}
      className={`rounded-xl border border-slate-200 bg-white shadow-sm ${
        showTable ? 'max-h-[calc(100vh-24rem)] overflow-y-auto overflow-x-auto' : ''
      }`}
    >
      <div className="sticky top-0 z-30 flex min-h-[68px] items-start justify-between gap-3 border-b border-slate-100 bg-white px-4 py-3">
        <div className="min-w-0">
          <h2 id={headingId} className="font-semibold text-slate-800">
            {title}
          </h2>
          <p className="text-xs text-slate-400">{description}</p>
        </div>
        <button
          type="button"
          onClick={() => setShowTable((visible) => !visible)}
          aria-controls={`${headingId}-content`}
          aria-expanded={showTable}
          className="shrink-0 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-700"
        >
          {showTable
            ? scope === 'season'
              ? 'Hide H2H (full season)'
              : 'Hide H2H'
            : scope === 'season'
              ? 'Show H2H (full season)'
              : 'Show H2H'}
        </button>
      </div>
      <div id={`${headingId}-content`} hidden={!showTable}>
      <table className="min-w-full border-collapse text-sm border border-slate-100">
        <thead className="sticky top-[68px] z-20">
          <tr className="bg-slate-100 text-left">
            <th className="px-4 py-3 font-semibold whitespace-nowrap border-l border-slate-100 first:border-l-0">League</th>
            <th className="px-4 py-3 font-semibold whitespace-nowrap border-l border-slate-100 first:border-l-0">Next match</th>
            <th className="min-w-[200px] px-4 py-3 font-semibold border-l border-slate-100 first:border-l-0">
              Recommend (Latest/Season)
            </th>
            <th className="min-w-[220px] px-4 py-3 font-semibold border-l border-slate-100 first:border-l-0">Head to head result</th>
            <th className="min-w-[220px] px-4 py-3 font-semibold border-l border-slate-100 first:border-l-0">Home Form</th>
            <th className="min-w-[220px] px-4 py-3 font-semibold border-l border-slate-100 first:border-l-0">Away Form</th>
          </tr>
          <tr className="bg-slate-50 text-left">
            <th className="px-2 py-2 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.league}
                onChange={(e) => setFilters((current) => ({ ...current, league: e.target.value }))}
                list="head-to-head-league-search-options"
                placeholder="search or select league…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
              <datalist id="head-to-head-league-search-options">
                {leagueSearchOptions.map((leagueName) => (
                  <option key={leagueName} value={leagueName} />
                ))}
              </datalist>
            </th>
            <th className="px-2 py-2 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.next}
                onChange={(e) => setFilters((current) => ({ ...current, next: e.target.value }))}
                placeholder="team/date…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-2 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.recommend}
                onChange={(e) => setFilters((current) => ({ ...current, recommend: e.target.value }))}
                list="head-to-head-recommendation-options"
                placeholder="search or select metric…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
              <datalist id="head-to-head-recommendation-options">
                {[...DISPLAY_METRIC_KEYS, ...HALF_COMPARISON_KEYS].map((key) => (
                  <option key={key} value={displayMetricLabel(key)} />
                ))}
              </datalist>
            </th>
            <th className="px-2 py-2 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.h2h}
                onChange={(e) => setFilters((current) => ({ ...current, h2h: e.target.value }))}
                placeholder="result…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-2 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.homeForm}
                onChange={(e) => setFilters((current) => ({ ...current, homeForm: e.target.value }))}
                placeholder="home form…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-2 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.awayForm}
                onChange={(e) => setFilters((current) => ({ ...current, awayForm: e.target.value }))}
                placeholder="away form…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {filteredPairs.length > 0 ? (
            filteredPairs.map((p) => {
              const leagueCountry = leagueCountryName(p.leagueId);
              const flagCode = countryFlagCode(leagueById(p.leagueId)?.country ?? '');
              const nextRound = formatRound(p.home.nextFixture?.round);
              return (
                <tr key={p.fixtureId}>
                  <td className="px-4 py-3 align-top text-slate-600 whitespace-nowrap border-l border-slate-100 first:border-l-0">
                    {p.leagueName}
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
                  </td>
                  <td className="px-4 py-3 align-top whitespace-nowrap border-l border-slate-100 first:border-l-0">
                    <div className="flex flex-col leading-tight">
                      <span className="text-slate-700">
                        <span className="inline-flex flex-col">
                          <span>{formatTeamWithRank(p.home.teamName, p.home.teamRank)} <span className="text-xs text-slate-400">(Home)</span></span>
                          <span className="text-xs font-medium">
                            {(() => {
                              const counts = teamRecordCounts(p.home);
                              return <><span className={`text-qualify ${recordCountClass(counts, 'W')}`}>W:{counts.W}</span>{' '}<span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>D:{counts.D}</span>{' '}<span className={`text-fail ${recordCountClass(counts, 'L')}`}>L:{counts.L}</span></>;
                            })()}
                          </span>
                        </span>{' '}
                        vs{' '}
                        <span className="inline-flex flex-col">
                          <span>{formatTeamWithRank(p.away.teamName, p.away.teamRank)} <span className="text-xs text-slate-400">(Away)</span></span>
                          <span className="text-xs font-medium">
                            {(() => {
                              const counts = teamRecordCounts(p.away);
                              return <><span className={`text-qualify ${recordCountClass(counts, 'W')}`}>W:{counts.W}</span>{' '}<span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>D:{counts.D}</span>{' '}<span className={`text-fail ${recordCountClass(counts, 'L')}`}>L:{counts.L}</span></>;
                            })()}
                          </span>
                        </span>
                      </span>
                      <span className="text-xs text-slate-400">
                        {new Date(p.date).toLocaleString('en-GB', {
                          timeZone: 'Asia/Bangkok',
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      {nextRound && (
                        <span className="text-xs text-slate-400">
                          round: {nextRound}
                        </span>
                      )}
                      <div className="mt-2 flex items-center gap-3 border-t border-slate-100 pt-2 text-[10px] font-normal text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <span>Home</span>
                          <FormBadges form={p.home.form} />
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span>Away</span>
                          <FormBadges form={p.away.form} />
                        </span>
                      </div>
                    </div>
                  </td>
                  <td className="min-w-[220px] px-4 py-3 align-top border-l border-slate-100 first:border-l-0">
                    <div className="space-y-2">
                      {(() => {
                        const grouped = groupRecommendationLabels(p.matched);
                        const sections = [
                          { title: 'Shared by both teams', items: grouped.shared },
                          { title: p.home.teamName, items: grouped.home },
                          { title: p.away.teamName, items: grouped.away },
                        ];
                        return sections
                          .filter((section) => section.items.length > 0)
                          .map((section) => (
                            <div
                              key={section.title}
                              className="rounded-lg border border-slate-200 bg-transparent p-2"
                            >
                              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                {section.title}
                              </p>
                              <div className="mt-1 flex flex-col gap-1">
                                {section.items.map((label) => (
                                  <span key={label} className="font-semibold text-qualify">
                                    {recommendationLabel(label, p)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          ));
                      })()}
                    </div>
                  </td>
                  <td className="min-w-[220px] px-4 py-3 align-top border-l border-slate-100 first:border-l-0">
                    {p.h2h.length > 0 ? (
                      <div className="flex flex-col gap-0.5 text-xs text-slate-600">
                        {p.h2h.map((m) => (
                          <span key={`${m.date}-${m.homeTeam}`} className="text-slate-600">
                            <span className="mr-1 text-slate-400 italic">
                              {new Date(m.date).toLocaleDateString('en-GB', {
                                timeZone: 'Asia/Bangkok',
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </span>
                            <span className={m.homeGoals > m.awayGoals ? 'text-qualify' : m.homeGoals < m.awayGoals ? 'text-fail' : 'text-slate-600'}>
                              {m.homeTeam}
                            </span>{' '}
                            (Home){' '}
                            <strong>{m.homeGoals}:{m.awayGoals}</strong>{' '}
                            <span className={m.awayGoals > m.homeGoals ? 'text-qualify' : m.awayGoals < m.homeGoals ? 'text-fail' : 'text-slate-600'}>
                              {m.awayTeam}
                            </span>{' '}
                            (Away)
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  {[p.home, p.away].map((team, index) => {
                    const matches = currentSeasonFormMatches(team);
                    const venue = formVenues[team.teamId] ?? 'all';
                    const venueMatches = matches.filter((match) => {
                      if (venue === 'all') return true;
                      const teamIsHome = match.homeTeam === team.teamName;
                      return venue === 'home' ? teamIsHome : !teamIsHome;
                    });
                    const visibleMatches = venueMatches.slice(0, 5);
                    const venueCounts = recordCountsForMatches(
                      venueMatches,
                      team.teamName,
                    );
                    const setVenue = (next: FormVenue) =>
                      setFormVenues((current) => ({
                        ...current,
                        [team.teamId]: next,
                      }));
                    return (
                      <td
                        key={index === 0 ? 'home-form' : 'away-form'}
                        className="min-w-[220px] px-4 py-3 align-top border-l border-slate-100 first:border-l-0"
                      >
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
                          <span className={`text-qualify ${recordCountClass(venueCounts, 'W')}`}>W:{venueCounts.W}</span>{' '}
                          <span className={`text-slate-500 ${recordCountClass(venueCounts, 'D')}`}>D:{venueCounts.D}</span>{' '}
                          <span className={`text-fail ${recordCountClass(venueCounts, 'L')}`}>L:{venueCounts.L}</span>
                        </div>
                        {visibleMatches.length > 0 ? (
                          <div className="flex flex-col gap-0.5 text-xs text-slate-600">
                            {visibleMatches.map((match) => {
                              const teamIsHome = match.homeTeam === team.teamName;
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
                                <span
                                  key={`${match.fixtureId}-${match.date}`}
                                  className={resultClass}
                                >
                                  <span className="mr-1 italic text-slate-400">
                                    {new Date(match.date).toLocaleDateString('en-GB', {
                                      timeZone: 'Asia/Bangkok',
                                      day: '2-digit',
                                      month: 'short',
                                      year: 'numeric',
                                    })}
                                  </span>
                                  {match.homeTeam}{' '}
                                  <strong>
                                    {match.homeGoals}:{match.awayGoals}
                                  </strong>{' '}
                                  {match.awayTeam}
                                </span>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                        {venueMatches.length > 5 && (
                          <button
                            type="button"
                            onClick={() => {
                              setFormModalTeam(team);
                              setFormModalVenue(venue);
                            }}
                            className="mt-2 text-xs font-semibold text-slate-600 underline"
                          >
                            More
                          </button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })
          ) : (
            <tr>
              <td colSpan={6} className="px-4 py-6 text-sm text-slate-500">
                <p>No upcoming head-to-head fixtures match the current filters yet.</p>
                <p className="mt-1 text-xs text-slate-400">
                  Both opposing teams must qualify for at least one shared metric.
                </p>
              </td>
            </tr>
          )}
        </tbody>
      </table>
      </div>
      {formModalTeam && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="presentation"
          onClick={() => {
            setFormModalTeam(null);
            setFormModalVenue('all');
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="head-to-head-form-history-title"
            className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 p-4">
              <div>
                <h2 id="head-to-head-form-history-title" className="font-semibold text-slate-800">
                  {formModalTeam.teamName} — Form
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Completed current-season matches, newest first
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setFormModalTeam(null);
                  setFormModalVenue('all');
                }}
                className="rounded border border-slate-300 px-2 py-1 text-sm text-slate-700"
              >
                Close
              </button>
            </div>
            <div className="overflow-y-auto p-4">
              <div className="mb-3 flex gap-1">
                {(['all', 'home', 'away'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setFormModalVenue(option)}
                    className={`rounded border px-2 py-0.5 text-xs font-medium ${
                      formModalVenue === option
                        ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                        : 'border-slate-300 text-slate-500'
                    }`}
                  >
                    {option[0].toUpperCase() + option.slice(1)}
                  </button>
                ))}
              </div>
              {(() => {
                const modalMatches = currentSeasonFormMatches(formModalTeam).filter(
                  (match) => {
                    if (formModalVenue === 'all') return true;
                    const teamIsHome = match.homeTeam === formModalTeam.teamName;
                    return formModalVenue === 'home' ? teamIsHome : !teamIsHome;
                  },
                );
                const counts = recordCountsForMatches(
                  modalMatches,
                  formModalTeam.teamName,
                );
                return (
                  <div className="mb-3 text-xs font-medium">
                    <span className={`text-qualify ${recordCountClass(counts, 'W')}`}>W:{counts.W}</span>{' '}
                    <span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>D:{counts.D}</span>{' '}
                    <span className={`text-fail ${recordCountClass(counts, 'L')}`}>L:{counts.L}</span>
                  </div>
                );
              })()}
              <div className="flex flex-col gap-1 text-xs text-slate-600">
                {currentSeasonFormMatches(formModalTeam)
                  .filter((match) => {
                    if (formModalVenue === 'all') return true;
                    const teamIsHome = match.homeTeam === formModalTeam.teamName;
                    return formModalVenue === 'home' ? teamIsHome : !teamIsHome;
                  })
                  .map((match) => {
                  const teamIsHome = match.homeTeam === formModalTeam.teamName;
                  const teamGoals = teamIsHome ? match.homeGoals : match.awayGoals;
                  const opponentGoals = teamIsHome ? match.awayGoals : match.homeGoals;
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
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
