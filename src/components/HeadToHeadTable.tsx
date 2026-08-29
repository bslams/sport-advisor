import { useMemo, useState } from 'react';
import { ScanCriteria, TeamStatRow } from '../../shared/types';
import {
  countryFlagCode,
  formatRound,
  formatTeamWithRank,
  leagueById,
} from '../../shared/leagues';
import { buildHeadToHeadRows, HeadToHeadRow, leagueCountryName } from '../lib/headToHead';

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
  daysAhead?: number;
  scope?: 'latest' | 'season';
}

function headToHeadSearchText(pair: HeadToHeadRow): {
  league: string;
  next: string;
  recommend: string;
  h2h: string;
} {
  const nextDate = new Date(pair.date).toLocaleString('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  const nextRound = formatRound(pair.home.nextFixture?.round);
  const nextText = [
    formatTeamWithRank(pair.home.teamName, pair.home.teamRank),
    formatTeamWithRank(pair.away.teamName, pair.away.teamRank),
    pair.home.nextFixture?.home ? 'home' : 'away',
    nextDate,
    nextRound ?? '',
    pair.home.teamName,
    pair.away.teamName,
  ].join(' ');

  const h2hText = pair.h2h
    .map((m) => {
      const matchDate = new Date(m.date).toLocaleDateString('en-GB', {
        timeZone: 'Asia/Bangkok',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      return `${m.homeTeam} ${m.awayTeam} ${m.homeGoals}:${m.awayGoals} ${matchDate}`;
    })
    .join(' ');

  return {
    league: `${pair.leagueName} ${leagueCountryName(pair.leagueId)}`,
    next: nextText,
    recommend: pair.matched.join(' '),
    h2h: h2hText,
  };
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
}: Props) {
  const [filters, setFilters] = useState({
    league: '',
    next: '',
    recommend: '',
    h2h: '',
  });

  const pairs = useMemo(
    () =>
      buildHeadToHeadRows({
        rows,
        criteria,
        allRows,
        daysAhead,
        scope,
      }),
    [rows, allRows, criteria, daysAhead, scope],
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
        textMatches(searchText.h2h, filters.h2h)
      );
    });
  }, [pairs, filters]);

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

  return (
    <section
      aria-labelledby={headingId}
      className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      <div className="border-b border-slate-100 px-4 py-3">
        <h2 id={headingId} className="font-semibold text-slate-800">
          {title}
        </h2>
        <p className="text-xs text-slate-400">{description}</p>
      </div>
      <table className="min-w-full border-collapse text-sm border border-slate-100">
        <thead>
          <tr className="bg-slate-100 text-left">
            <th className="px-4 py-3 font-semibold whitespace-nowrap border-l border-slate-100 first:border-l-0">League</th>
            <th className="px-4 py-3 font-semibold whitespace-nowrap border-l border-slate-100 first:border-l-0">Next match</th>
            <th className="min-w-[200px] px-4 py-3 font-semibold border-l border-slate-100 first:border-l-0">Recommend</th>
            <th className="min-w-[220px] px-4 py-3 font-semibold border-l border-slate-100 first:border-l-0">Head to head result</th>
          </tr>
          <tr className="bg-slate-50 text-left">
            <th className="px-2 py-2 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.league}
                onChange={(e) => setFilters((current) => ({ ...current, league: e.target.value }))}
                placeholder="league…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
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
                placeholder="metric…"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-normal"
              />
            </th>
            <th className="px-2 py-2 border-l border-slate-100 first:border-l-0">
              <input
                value={filters.h2h}
                onChange={(e) => setFilters((current) => ({ ...current, h2h: e.target.value }))}
                placeholder="result…"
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
                <tr key={p.fixtureId} className="hover:bg-slate-50">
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
                        {formatTeamWithRank(p.home.teamName, p.home.teamRank)}{' '}
                        <span className="text-xs text-slate-400">(Home)</span> vs{' '}
                        {formatTeamWithRank(p.away.teamName, p.away.teamRank)}{' '}
                        <span className="text-xs text-slate-400">(Away)</span>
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
                    </div>
                  </td>
                  <td className="min-w-[200px] px-4 py-3 align-top border-l border-slate-100 first:border-l-0">
                    <div className="flex flex-col gap-1">
                      {p.matched.map((label) => (
                        <span key={label} className="font-semibold text-qualify">
                          {label}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="min-w-[220px] px-4 py-3 align-top border-l border-slate-100 first:border-l-0">
                    {p.h2h.length > 0 ? (
                      <div className="flex flex-col gap-0.5 text-xs text-slate-600">
                        {p.h2h.map((m) => (
                          <span key={`${m.date}-${m.homeTeam}`}>
                            <span className="mr-1 text-slate-400">
                              {new Date(m.date).toLocaleDateString('en-GB', {
                                timeZone: 'Asia/Bangkok',
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </span>
                            {m.homeTeam} (Home) {m.homeGoals}:{m.awayGoals}{' '}
                            {m.awayTeam} (Away)
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              );
            })
          ) : (
            <tr>
              <td colSpan={4} className="px-4 py-6 text-sm text-slate-500">
                <p>No upcoming head-to-head fixtures match the current filters yet.</p>
                <p className="mt-1 text-xs text-slate-400">
                  Both opposing teams must qualify for at least one shared metric.
                </p>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
