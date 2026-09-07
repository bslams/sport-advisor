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
import { FormBadges } from './FormBadges';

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
  const [showTable, setShowTable] = useState(true);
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

    const scopedCriteria =
      scope === 'season' ? { ...criteria, lastN: NaN } : criteria;
    const formatPercent = (percent: number | null) =>
      percent === null ? '—' : `${percent}%`;

    if (directionalMatch) {
      const team = directionalMatch[2] === 'home' ? pair.home : pair.away;
      return (
        <>
          <span>{label}</span>{' '}
          <span className="font-normal text-slate-500">
            ({formatPercent(displayMetricStat(team, metricKey, scopedCriteria).percent)})
          </span>
        </>
      );
    }

    return (
      <>
        <span>{label}</span>{' '}
        <span className="font-normal text-slate-500">
          (H:{formatPercent(displayMetricStat(pair.home, metricKey, scopedCriteria).percent)}
          /A:{formatPercent(displayMetricStat(pair.away, metricKey, scopedCriteria).percent)})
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
                          { title: 'Home', items: grouped.home },
                          { title: 'Away', items: grouped.away },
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
      </div>
    </section>
  );
}
