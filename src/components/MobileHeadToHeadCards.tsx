import { useMemo } from 'react';
import {
  countryFlagCode,
  formatRound,
  formatTeamWithRank,
  leagueById,
} from '../../shared/leagues';
import { ScanCriteria, TeamStatRow } from '../../shared/types';
import {
  buildHeadToHeadRows,
  HeadToHeadRow,
  HeadToHeadScope,
} from '../lib/headToHead';

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
  daysAhead?: number;
  scope?: HeadToHeadScope;
}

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

function HeadToHeadCard({ pair }: { pair: HeadToHeadRow }) {
  const flagCode = countryFlagCode(leagueById(pair.leagueId)?.country ?? '');
  const nextRound = formatRound(pair.home.nextFixture?.round);

  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <p className="flex min-w-0 items-center gap-1 text-xs font-medium text-slate-500">
          <span className="truncate">{pair.leagueName}</span>
          {flagCode && (
            <img
              src={`https://flagcdn.com/16x12/${flagCode}.png`}
              alt=""
              className="h-[9px] w-3 shrink-0"
            />
          )}
        </p>
        <time
          dateTime={pair.date}
          className="shrink-0 text-right text-xs text-slate-500"
        >
          {formatMatchDate(pair.date)}
        </time>
      </div>

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Home
          </p>
          <p className="mt-1 break-words text-sm font-semibold text-slate-800">
            {formatTeamWithRank(pair.home.teamName, pair.home.teamRank)}
          </p>
        </div>
        <span className="text-xs font-semibold text-slate-400">vs</span>
        <div className="min-w-0 text-right">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Away
          </p>
          <p className="mt-1 break-words text-sm font-semibold text-slate-800">
            {formatTeamWithRank(pair.away.teamName, pair.away.teamRank)}
          </p>
        </div>
      </div>

      <div className="mt-4 rounded-xl border border-emerald-100 bg-emerald-50/60 p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Shared recommendation
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {pair.matched.map((label) => (
            <span
              key={label}
              className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-qualify shadow-sm"
            >
              {label}
            </span>
          ))}
        </div>
      </div>

      {nextRound && (
        <p className="mt-3 text-xs text-slate-500">Round: {nextRound}</p>
      )}

      <details className="mt-4 rounded-xl border border-slate-200">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-semibold text-slate-700 [&::-webkit-details-marker]:hidden">
          <span>Previous meetings</span>
          <span className="text-xs font-normal text-slate-400">
            {pair.h2h.length} found
          </span>
        </summary>
        <div className="border-t border-slate-100 p-3">
          {pair.h2h.length > 0 ? (
            <ul className="divide-y divide-slate-100">
              {pair.h2h.map((match) => (
                <li
                  key={`${match.date}-${match.homeTeam}`}
                  className="flex items-start gap-3 py-2 first:pt-0 last:pb-0"
                >
                  <time
                    dateTime={match.date}
                    className="shrink-0 text-xs text-slate-400"
                  >
                    {formatMatchDate(match.date, false)}
                  </time>
                  <span className="min-w-0 break-words text-right text-xs text-slate-600">
                    {match.homeTeam}{' '}
                    <strong className="text-slate-800">
                      {match.homeGoals}:{match.awayGoals}
                    </strong>{' '}
                    {match.awayTeam}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-400">No previous meetings found.</p>
          )}
        </div>
      </details>
    </article>
  );
}

export function MobileHeadToHeadCards({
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

  if (pairs.length === 0) return null;

  const headingId =
    scope === 'season' ? 'mobile-head-to-head-season' : 'mobile-head-to-head-latest';

  return (
    <section aria-labelledby={headingId}>
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 id={headingId} className="font-semibold text-slate-800">
          Shared recommendations
          {scope === 'season' ? ' (full current season)' : ''}
        </h2>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          {scope === 'season'
            ? 'Fixtures where both teams qualify for the same metric using all current-season matches.'
            : 'Fixtures where both opposing teams independently qualify for the same metric.'}
        </p>
      </div>
      <div className="mt-3 space-y-3">
        {pairs.map((pair) => (
          <HeadToHeadCard key={pair.fixtureId} pair={pair} />
        ))}
      </div>
    </section>
  );
}
