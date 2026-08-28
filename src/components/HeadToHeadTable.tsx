import { useMemo } from 'react';
import { ScanCriteria, TeamStatRow } from '../../shared/types';
import {
  countryFlagCode,
  formatRound,
  formatTeamWithRank,
  leagueById,
} from '../../shared/leagues';
import { buildHeadToHeadRows } from '../lib/headToHead';

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
  daysAhead?: number;
  scope?: 'latest' | 'season';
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
      {pairs.length > 0 ? (
        <table className="min-w-full border-collapse text-sm border border-slate-100">
          <thead>
            <tr className="bg-slate-100 text-left">
              <th className="px-4 py-3 font-semibold whitespace-nowrap border-l border-slate-100 first:border-l-0">League</th>
              <th className="px-4 py-3 font-semibold whitespace-nowrap border-l border-slate-100 first:border-l-0">Next match</th>
              <th className="min-w-[200px] px-4 py-3 font-semibold border-l border-slate-100 first:border-l-0">Recommend</th>
              <th className="min-w-[220px] px-4 py-3 font-semibold border-l border-slate-100 first:border-l-0">Head to head result</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pairs.map((p) => {
              const flagCode = countryFlagCode(leagueById(p.leagueId)?.country ?? '');
              const nextRound = formatRound(p.home.nextFixture?.round);
              return (
                <tr key={p.fixtureId} className="hover:bg-slate-50">
                  <td className="px-4 py-3 align-top text-slate-600 whitespace-nowrap border-l border-slate-100 first:border-l-0">
                    {p.leagueName}
                    {flagCode && (
                      <img
                        src={`https://flagcdn.com/16x12/${flagCode}.png`}
                        alt=""
                        className="ml-1 inline-block h-[9px] w-3 align-[1px]"
                      />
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
                              {new Date(m.date).toLocaleString('en-GB', {
                                timeZone: 'Asia/Bangkok',
                                day: '2-digit',
                                month: 'short',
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
            })}
          </tbody>
        </table>
      ) : (
        <div className="px-4 py-6 text-sm text-slate-500">
          <p>No upcoming head-to-head fixtures match the current filters yet.</p>
          <p className="mt-1 text-xs text-slate-400">
            Both opposing teams must qualify for at least one shared metric.
          </p>
        </div>
      )}
    </section>
  );
}
