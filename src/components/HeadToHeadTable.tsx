import { useMemo } from 'react';
import { METRIC_KEYS, METRIC_LABELS, ScanCriteria, TeamStatRow } from '../../shared/types';
import {
  getMetricStat,
  isFixtureUpcomingWithinCalendarDays,
  metricQualifies,
  recommendedMetrics,
} from '../../shared/stats';
import {
  countryFlagCode,
  formatRound,
  formatTeamWithRank,
  leagueById,
  matchBelongsToLeaguePhase,
} from '../../shared/leagues';

interface Props {
  rows: TeamStatRow[];
  criteria: ScanCriteria;
  allRows?: TeamStatRow[];
  daysAhead?: number;
  scope?: 'latest' | 'season';
}

interface HeadToHeadRow {
  fixtureId: number;
  leagueId: number;
  leagueName: string;
  home: TeamStatRow;
  away: TeamStatRow;
  date: string;
  matched: string[]; // METRIC_LABELS shared by both teams
  h2h: { date: string; homeTeam: string; awayTeam: string; homeGoals: number; awayGoals: number }[];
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
  const pairs = useMemo(() => {
    const sourceRows =
      scope === 'season' && allRows
        ? allRows.filter(
            (r) =>
              isFixtureUpcomingWithinCalendarDays(r.nextFixture?.date, daysAhead) &&
              (!Number.isFinite(criteria.minMatchesPlayed) ||
                r.seasonMatchesPlayed >= criteria.minMatchesPlayed),
          )
        : rows;
    const byFixture = new Map<number, TeamStatRow[]>();
    for (const r of sourceRows) {
      const fixtureId = r.nextFixture?.fixtureId;
      if (fixtureId === undefined) continue;
      const list = byFixture.get(fixtureId) ?? [];
      list.push(r);
      byFixture.set(fixtureId, list);
    }

    const result: HeadToHeadRow[] = [];
    for (const [fixtureId, teamRows] of byFixture) {
      // Only a genuine head-to-head overlap: exactly the two opposing teams
      // both present in the current result set.
      if (teamRows.length !== 2) continue;
      const [a, b] = teamRows;

      const recommendationMetrics = (row: TeamStatRow) =>
        scope === 'season'
          ? METRIC_KEYS.filter(
              (k) =>
                criteria.enabledMetrics[k] &&
                metricQualifies(
                  getMetricStat(row.season, k),
                  criteria.threshold,
                ),
            )
          : recommendedMetrics(row, criteria);

      const recA = recommendationMetrics(a);
      const recB = recommendationMetrics(b);
      const matched = METRIC_KEYS.filter((k) => recA.includes(k) && recB.includes(k));
      if (matched.length === 0) continue;

      const home = a.nextFixture?.home ? a : b;
      const away = home === a ? b : a;

      // Real head-to-head results: matches where these two exact teams met
      // within this same league/competition phase (matchLog is scoped per-league),
      // across current + previous season, latest 5 first.
      const phase = home.nextFixture?.phase ?? 'main';
      const h2h = (home.matchLog ?? [])
        .filter(
          (m) =>
            matchBelongsToLeaguePhase(home.leagueId, phase, m.phase) &&
            ((m.homeTeam === home.teamName && m.awayTeam === away.teamName) ||
              (m.homeTeam === away.teamName && m.awayTeam === home.teamName)),
        )
        .sort((x, y) => y.date.localeCompare(x.date))
        .slice(0, 5)
        .map((m) => ({
          date: m.date,
          homeTeam: m.homeTeam,
          awayTeam: m.awayTeam,
          homeGoals: m.homeGoals,
          awayGoals: m.awayGoals,
        }));

      result.push({
        fixtureId,
        leagueId: a.leagueId,
        leagueName: a.leagueName,
        home,
        away,
        date: a.nextFixture!.date,
        matched: matched.map((k) => METRIC_LABELS[k]),
        h2h,
      });
    }

    return result.sort((x, y) => new Date(x.date).getTime() - new Date(y.date).getTime());
  }, [rows, allRows, criteria, daysAhead, scope]);

  if (pairs.length === 0) return null;

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 px-4 py-3">
        <h2 className="font-semibold text-slate-800">
          Matches where two opposing teams share a recommendation
          {scope === 'season' ? ' (full current season)' : ''}
        </h2>
        <p className="text-xs text-slate-400">
          Fixtures where both opposing teams independently qualify for the same
          metric(s)
          {scope === 'season' ? ' using all current-season matches.' : '.'}
        </p>
      </div>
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
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        {m.homeTeam} (Home) {m.homeGoals}:{m.awayGoals} {m.awayTeam} (Away)
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </td>
            </tr>
          );})}
        </tbody>
      </table>
    </div>
  );
}
