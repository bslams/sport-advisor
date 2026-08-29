import { useMemo, useState } from 'react';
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
  leagueCountryName,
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
    year: 'numeric',
    ...(withTime
      ? { hour: '2-digit', minute: '2-digit' }
      : {}),
  });
}

function headToHeadSearchText(pair: HeadToHeadRow): {
  league: string;
  next: string;
  recommend: string;
  h2h: string;
} {
  const nextDate = formatMatchDate(pair.date);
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
    .map((match) => {
      const matchDate = formatMatchDate(match.date, false);
      return `${match.homeTeam} ${match.awayTeam} ${match.homeGoals}:${match.awayGoals} ${matchDate}`;
    })
    .join(' ');

  return {
    league: `${pair.leagueName} ${leagueCountryName(pair.leagueId)}`,
    next: nextText,
    recommend: pair.matched.join(' '),
    h2h: h2hText,
  };
}

function HeadToHeadCard({ pair }: { pair: HeadToHeadRow }) {
  const leagueCountry = leagueCountryName(pair.leagueId);
  const flagCode = countryFlagCode(leagueById(pair.leagueId)?.country ?? '');
  const nextRound = formatRound(pair.home.nextFixture?.round);

  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <p className="flex min-w-0 items-center gap-1 text-xs font-medium text-slate-500">
          <span className="truncate">{pair.leagueName}</span>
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
  const [showCards, setShowCards] = useState(true);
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
    const matches = (text: string, query: string) =>
      !query || text.toLowerCase().includes(query.toLowerCase());

    return pairs.filter((pair) => {
      const search = headToHeadSearchText(pair);
      return (
        matches(search.league, filters.league) &&
        matches(search.next, filters.next) &&
        matches(search.recommend, filters.recommend) &&
        matches(search.h2h, filters.h2h)
      );
    });
  }, [pairs, filters]);

  const headingId =
    scope === 'season' ? 'mobile-head-to-head-season' : 'mobile-head-to-head-latest';
  const cardsId = `${headingId}-cards`;
  const headerClasses =
    scope === 'season'
      ? {
          container: 'border-violet-200 bg-violet-50/70',
          divider: 'border-violet-200',
          title: 'text-violet-950',
          button:
            'border-violet-300 text-violet-800 hover:bg-violet-100',
        }
      : {
          container: 'border-emerald-200 bg-emerald-50/70',
          divider: 'border-emerald-200',
          title: 'text-emerald-950',
          button:
            'border-emerald-300 text-emerald-800 hover:bg-emerald-100',
        };

  return (
    <section
      aria-labelledby={headingId}
      className={`overflow-hidden rounded-2xl border bg-white shadow-sm ${headerClasses.container}`}
    >
      <button
        type="button"
        onClick={() => setShowCards((visible) => !visible)}
        aria-controls={cardsId}
        aria-expanded={showCards}
        className={`flex w-full cursor-pointer items-center justify-between gap-3 border-b p-4 text-left hover:bg-white/30 focus:outline-none focus:ring-2 focus:ring-inset ${headerClasses.divider}`}
      >
        <span className="min-w-0">
          <span
            id={headingId}
            role="heading"
            aria-level={2}
            className={`block break-words font-semibold ${headerClasses.title}`}
          >
            Head to head: shared recommendations
            {scope === 'season' ? ' (full current season)' : ''}
          </span>
          <span className="mt-1 block text-xs leading-5 text-slate-600">
            {scope === 'season'
              ? 'Fixtures where both teams qualify for the same metric using all current-season matches.'
              : 'Fixtures where both opposing teams independently qualify for the same metric.'}
          </span>
        </span>
        <span
          className={`min-h-11 shrink-0 rounded-xl border px-3 py-2 text-xs font-semibold ${headerClasses.button}`}
        >
          {showCards ? 'Hide' : 'Show'}
        </span>
      </button>
      <div id={cardsId} className="space-y-3 bg-white p-4" hidden={!showCards}>
        <div className="grid gap-2 sm:grid-cols-2">
          <input
            value={filters.league}
            onChange={(e) => setFilters((current) => ({ ...current, league: e.target.value }))}
            placeholder="Search league…"
            className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            value={filters.next}
            onChange={(e) => setFilters((current) => ({ ...current, next: e.target.value }))}
            placeholder="Search next match…"
            className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            value={filters.recommend}
            onChange={(e) => setFilters((current) => ({ ...current, recommend: e.target.value }))}
            placeholder="Search metric…"
            className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            value={filters.h2h}
            onChange={(e) => setFilters((current) => ({ ...current, h2h: e.target.value }))}
            placeholder="Search result…"
            className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        {filteredPairs.length > 0 ? (
          filteredPairs.map((pair) => (
            <HeadToHeadCard key={pair.fixtureId} pair={pair} />
          ))
        ) : (
          <div className="rounded-xl border border-dashed border-slate-200 p-4 text-sm text-slate-500">
            <p>No upcoming head-to-head fixtures match the current filters yet.</p>
            <p className="mt-1 text-xs text-slate-400">
              Both opposing teams must qualify for at least one shared metric.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
