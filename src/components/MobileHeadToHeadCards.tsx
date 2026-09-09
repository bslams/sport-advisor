import { useMemo, useState } from 'react';
import {
  countryFlagCode,
  formatRound,
  formatTeamWithRank,
  leagueById,
} from '../../shared/leagues';
import { H2HMatch, ScanCriteria, TeamStatRow } from '../../shared/types';
import {
  buildHeadToHeadRows,
  headToHeadSearchText,
  HeadToHeadRow,
  HeadToHeadScope,
  leagueCountryName,
} from '../lib/headToHead';
import {
  FormBadges,
  recordCountClass,
  recordCountsForMatches,
  teamRecordCounts,
} from './FormBadges';
import {
  displayMetricLabel,
  displayMetricStat,
  DISPLAY_METRIC_KEYS,
  HALF_COMPARISON_KEYS,
} from '../lib/resultsView';

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
  daysAhead?: number;
  scope?: HeadToHeadScope;
  from?: Date;
  showAllMatchesOfDay?: boolean;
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

function directionalFormMatches(
  row: TeamStatRow,
): H2HMatch[] {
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

function MatchHistoryDetails({
  title,
  matches,
  teamName,
}: {
  title: string;
  matches: H2HMatch[];
  teamName: string;
}) {
  const [venue, setVenue] = useState<'all' | 'home' | 'away'>('all');
  const visibleMatches = matches.filter((match) => {
    if (venue === 'all') return true;
    const teamIsHome = match.homeTeam === teamName;
    return venue === 'home' ? teamIsHome : !teamIsHome;
  });
  const counts = recordCountsForMatches(visibleMatches, teamName);

  return (
    <details className="mt-4 rounded-xl border border-slate-200">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-semibold text-slate-700 [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <span className="text-xs font-normal text-slate-400">
          {visibleMatches.length} found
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
        {visibleMatches.length > 0 ? (
          <ul className="space-y-1">
            {visibleMatches.map((match) => {
              const teamIsHome = match.homeTeam === teamName;
              const teamGoals = teamIsHome ? match.homeGoals : match.awayGoals;
              const opponentGoals = teamIsHome ? match.awayGoals : match.homeGoals;
              const resultClass =
                teamGoals > opponentGoals
                  ? 'text-qualify'
                  : teamGoals < opponentGoals
                    ? 'text-fail'
                    : 'text-slate-600';
              return (
                <li
                  key={`${match.fixtureId}-${match.date}`}
                  className="flex items-start gap-2 py-0.5 text-slate-600"
                >
                  <time
                    dateTime={match.date}
                    className="shrink-0 text-xs italic text-slate-400"
                  >
                    {formatMatchDate(match.date, false)}
                  </time>
                  <span className={`min-w-0 break-words text-right text-xs ${resultClass}`}>
                    {match.homeTeam}{' '}
                    <strong className="text-slate-800">
                      {match.homeGoals}:{match.awayGoals}
                    </strong>{' '}
                    {match.awayTeam}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-slate-400">No completed matches found.</p>
        )}
      </div>
    </details>
  );
}

function HeadToHeadCard({
  pair,
  criteria,
}: {
  pair: HeadToHeadRow;
  criteria: ScanCriteria;
}) {
  const [showDetails, setShowDetails] = useState(true);
  const leagueCountry = leagueCountryName(pair.leagueId);
  const flagCode = countryFlagCode(leagueById(pair.leagueId)?.country ?? '');
  const nextRound = formatRound(pair.home.nextFixture?.round);
  const recommendationLabel = (label: string) => {
    const directionalMatch = label.match(/^(.*) \((home|away)\)$/);
    const metricLabel = directionalMatch?.[1] ?? label;
    const metricKey = [...DISPLAY_METRIC_KEYS, ...HALF_COMPARISON_KEYS].find(
      (key) => displayMetricLabel(key) === metricLabel,
    );
    if (!metricKey) return <>{label}</>;
    const formatPercent = (percent: number | null) =>
      percent === null ? '—' : `${percent}%`;
    const formatTeamPercent = (team: (typeof pair)['home']) => {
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
          {label}{' '}
          <span className="font-normal text-slate-500">
            ({formatTeamPercent(team)})
          </span>
        </>
      );
    }
    return (
      <>
        {label}{' '}
        <span className="font-normal text-slate-500">
          (H:{formatTeamPercent(pair.home)} / A:{formatTeamPercent(pair.away)})
        </span>
      </>
    );
  };

  const groupedRecommendationLabels = (labels: string[]) => {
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

  const recommendationGroups = groupedRecommendationLabels(pair.matched);
  const homeFormMatches = directionalFormMatches(pair.home);
  const awayFormMatches = directionalFormMatches(pair.away);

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
          <span className="block">{formatMatchDate(pair.date)}</span>
          {nextRound && (
            <span className="mt-1 block text-[11px] text-slate-400">
              Round: {nextRound}
            </span>
          )}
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
          <p className="mt-1 text-xs font-medium">
            {(() => {
              const counts = teamRecordCounts(pair.home);
              return <><span className={`text-qualify ${recordCountClass(counts, 'W')}`}>W:{counts.W}</span>{' '}<span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>D:{counts.D}</span>{' '}<span className={`text-fail ${recordCountClass(counts, 'L')}`}>L:{counts.L}</span></>;
            })()}
          </p>
          <div className="mt-1">
            <FormBadges form={pair.home.form} />
          </div>
        </div>
        <span className="text-xs font-semibold text-slate-400">vs</span>
        <div className="min-w-0 text-right">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Away
          </p>
          <p className="mt-1 break-words text-sm font-semibold text-slate-800">
            {formatTeamWithRank(pair.away.teamName, pair.away.teamRank)}
          </p>
          <p className="mt-1 text-xs font-medium">
            {(() => {
              const counts = teamRecordCounts(pair.away);
              return <><span className={`text-qualify ${recordCountClass(counts, 'W')}`}>W:{counts.W}</span>{' '}<span className={`text-slate-500 ${recordCountClass(counts, 'D')}`}>D:{counts.D}</span>{' '}<span className={`text-fail ${recordCountClass(counts, 'L')}`}>L:{counts.L}</span></>;
            })()}
          </p>
          <div className="mt-1 flex justify-end">
            <FormBadges form={pair.away.form} />
          </div>
        </div>
      </div>

      <div className="mt-3 flex justify-end">
        <button
          type="button"
          onClick={() => setShowDetails((visible) => !visible)}
          aria-expanded={showDetails}
          className="min-h-9 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700"
        >
          {showDetails ? 'Hide details' : 'Show details'}
        </button>
      </div>

      <div hidden={!showDetails}>
      <div className="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-transparent p-3">
        <p className="pb-2 text-xs font-semibold text-slate-600">
          Recommend (Latest/Season)
        </p>
        {[
          { title: 'Shared by both teams', items: recommendationGroups.shared },
          { title: pair.home.teamName, items: recommendationGroups.home },
          { title: pair.away.teamName, items: recommendationGroups.away },
        ]
          .filter((section) => section.items.length > 0)
          .map((section) => (
            <div key={section.title} className="py-2 first:pt-0 last:pb-0">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                {section.title}
              </p>
              <div className="mt-1 flex flex-wrap gap-2">
                {section.items.map((label) => (
                  <span
                    key={label}
                    className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-qualify shadow-sm"
                  >
                    {recommendationLabel(label)}
                  </span>
                ))}
              </div>
            </div>
          ))}
      </div>

      <details className="mt-4 rounded-xl border border-slate-200">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-semibold text-slate-700 [&::-webkit-details-marker]:hidden">
          <span>Previous meetings</span>
          <span className="text-xs font-normal text-slate-400">
            {pair.h2h.length} found
          </span>
        </summary>
        <div className="p-3">
          {pair.h2h.length > 0 ? (
            <ul className="space-y-1">
              {pair.h2h.map((match) => (
                <li
                  key={`${match.date}-${match.homeTeam}`}
                  className="flex items-start gap-2 py-0.5 text-slate-600"
                >
                  <time
                    dateTime={match.date}
                    className="shrink-0 text-xs italic text-slate-400"
                  >
                    {formatMatchDate(match.date, false)}
                  </time>
                  <span className="min-w-0 break-words text-right text-xs text-slate-600">
                    <span
                      className={
                        match.homeGoals > match.awayGoals
                          ? 'text-qualify'
                          : match.homeGoals < match.awayGoals
                            ? 'text-fail'
                            : 'text-slate-600'
                      }
                    >
                      {match.homeTeam}
                    </span>{' '}
                    <strong className="text-slate-800">
                      {match.homeGoals}:{match.awayGoals}
                    </strong>{' '}
                    <span
                      className={
                        match.awayGoals > match.homeGoals
                          ? 'text-qualify'
                          : match.awayGoals < match.homeGoals
                            ? 'text-fail'
                            : 'text-slate-600'
                      }
                    >
                      {match.awayTeam}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-400">No previous meetings found.</p>
          )}
        </div>
      </details>

      <MatchHistoryDetails
        title={`${pair.home.teamName} Form`}
        matches={homeFormMatches}
        teamName={pair.home.teamName}
      />
      <MatchHistoryDetails
        title={`${pair.away.teamName} Form`}
        matches={awayFormMatches}
        teamName={pair.away.teamName}
      />
      </div>
    </article>
  );
}

export function MobileHeadToHeadCards({
  rows,
  criteria,
  allRows,
  daysAhead = 7,
  scope = 'latest',
  from,
  showAllMatchesOfDay = false,
}: Props) {
  const [showCards, setShowCards] = useState(true);
  const [showFilters, setShowFilters] = useState(false);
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
        from,
        showAllMatchesOfDay,
      }),
    [rows, allRows, criteria, daysAhead, scope, from, showAllMatchesOfDay],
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
  const leagueSearchOptions = useMemo(
    () =>
      [...new Set(pairs.map((pair) => pair.leagueName).filter(Boolean))].sort(
        (a, b) => a.localeCompare(b),
      ),
    [pairs],
  );

  const headingId =
    scope === 'season' ? 'mobile-head-to-head-season' : 'mobile-head-to-head-latest';
  const cardsId = `${headingId}-cards`;
  const headerClasses =
    scope === 'season'
      ? {
          container: 'border-violet-200 bg-violet-50/70',
          divider: 'border-violet-200',
          title: 'text-sky-950',
          button:
            'border-sky-300 text-sky-800 hover:bg-sky-100',
        }
      : {
          container: 'border-emerald-200 bg-emerald-50/70',
          divider: 'border-emerald-200',
          title: 'text-sky-950',
          button:
            'border-sky-300 text-sky-800 hover:bg-sky-100',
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
        className={`flex w-full cursor-pointer items-center justify-between gap-3 border-b border-sky-200 bg-sky-50/70 p-4 text-left hover:bg-sky-100 focus:outline-none focus:ring-2 focus:ring-inset ${headerClasses.divider}`}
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
          <span className="mt-1 block text-xs leading-5 text-slate-500">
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
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={() => setShowFilters((visible) => !visible)}
            aria-controls={`${cardsId}-filters`}
            aria-expanded={showFilters}
            className="min-h-11 rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700"
          >
            {showFilters ? 'Hide filters' : 'Show filters'}
          </button>
        </div>
        <div id={`${cardsId}-filters`} hidden={!showFilters}>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              value={filters.league}
              onChange={(e) => setFilters((current) => ({ ...current, league: e.target.value }))}
              list="mobile-head-to-head-league-search-options"
              placeholder="Search or select league…"
              className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <datalist id="mobile-head-to-head-league-search-options">
              {leagueSearchOptions.map((leagueName) => (
                <option key={leagueName} value={leagueName} />
              ))}
            </datalist>
            <input
              value={filters.next}
              onChange={(e) => setFilters((current) => ({ ...current, next: e.target.value }))}
              placeholder="Search next match…"
              className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              value={filters.recommend}
              onChange={(e) => setFilters((current) => ({ ...current, recommend: e.target.value }))}
              list="mobile-head-to-head-recommendation-options"
              placeholder="Search or select metric…"
              className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <datalist id="mobile-head-to-head-recommendation-options">
              {[...DISPLAY_METRIC_KEYS, ...HALF_COMPARISON_KEYS].map((key) => (
                <option key={key} value={displayMetricLabel(key)} />
              ))}
            </datalist>
            <input
              value={filters.h2h}
              onChange={(e) => setFilters((current) => ({ ...current, h2h: e.target.value }))}
              placeholder="Search result…"
              className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>
        {filteredPairs.length > 0 ? (
          filteredPairs.map((pair) => (
            <HeadToHeadCard
              key={pair.fixtureId}
              pair={pair}
              criteria={criteria}
            />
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
