import { useMemo, useRef, useState } from 'react';
import { CriteriaPanel } from './components/CriteriaPanel';
import { ResultsTable } from './components/ResultsTable';
import { HeadToHeadTable } from './components/HeadToHeadTable';
import { MobileAppView } from './components/MobileAppView';
import { useScanData } from './lib/useScanData';
import { ScanCriteria } from '../shared/types';
import {
  DEFAULT_CRITERIA,
  criteriaAreActive,
  isFixtureOnCalendarDay,
  isFixtureUpcomingWithinCalendarDays,
  rowQualifies,
} from '../shared/stats';

export default function App() {
  const { payload, loading, error } = useScanData();
  const [criteria, setCriteria] = useState<ScanCriteria>(DEFAULT_CRITERIA);
  // Screen fixture window; email generation accepts the same values when
  // callers provide them through the email API.
  const [daysAhead, setDaysAhead] = useState<number>(2);
  const [showAllMatchesOfDay, setShowAllMatchesOfDay] = useState(false);
  const initialUpcomingFrom = useRef(new Date());
  const [upcomingFrom, setUpcomingFrom] = useState(initialUpcomingFrom.current);

  const active = criteriaAreActive(criteria);
  const days = Number.isFinite(daysAhead) && daysAhead > 0 ? Math.min(daysAhead, 7) : 7;

  const rows = useMemo(() => {
    if (!payload || !active) return [];
    return payload.rows.filter(
      (r) =>
        (showAllMatchesOfDay
          ? isFixtureOnCalendarDay(r.nextFixture?.date, upcomingFrom)
          : isFixtureUpcomingWithinCalendarDays(
              r.nextFixture?.date,
              days,
              upcomingFrom,
            )) &&
        rowQualifies(r, criteria),
    );
  }, [payload, criteria, active, days, upcomingFrom, showAllMatchesOfDay]);

  const resetCriteria = () => {
    setCriteria({
      ...DEFAULT_CRITERIA,
      enabledMetrics: { ...DEFAULT_CRITERIA.enabledMetrics },
      enabledCombinedMetrics: { ...DEFAULT_CRITERIA.enabledCombinedMetrics },
    });
    setUpcomingFrom(new Date(initialUpcomingFrom.current));
    setDaysAhead(2);
    setShowAllMatchesOfDay(false);
  };

  return (
    <div className="min-h-full">
      <div className="hidden lg:block">
        <div className="mx-auto max-w-[2640px] px-3 py-6 sm:px-6">
          <header className="mb-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">⚽ Sport Advisor</h1>
                <p className="text-sm text-slate-500">
                  Scan of top-league fixtures starting within the next {days} calendar day
                  {days === 1 ? '' : 's'} (today{days > 1 ? ` + next ${days - 1}` : ''}).{' '}
                  {payload && (
                    <span>
                      Source: <b>{payload.source}</b> · Season {payload.season} · Updated{' '}
                      {new Date(payload.generatedAt).toLocaleString('en-GB', {
                        timeZone: 'Asia/Bangkok',
                      })}
                    </span>
                  )}
                </p>
              </div>
            </div>
          </header>

          <div className="space-y-6">
            <CriteriaPanel
              criteria={criteria}
              onChange={setCriteria}
              onReset={resetCriteria}
              resultCount={rows.length}
              active={active}
              daysAhead={daysAhead}
              onDaysAheadChange={setDaysAhead}
              upcomingFrom={upcomingFrom}
              onUpcomingFromChange={setUpcomingFrom}
              showAllMatchesOfDay={showAllMatchesOfDay}
              onShowAllMatchesOfDayChange={setShowAllMatchesOfDay}
            />

            {loading && (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-slate-400">
                Loading match data…
              </div>
            )}
            {!loading && error && (
              <div className="rounded-xl border border-red-200 bg-red-50 p-8 text-center text-red-700">
                Real match data is unavailable: {error}
              </div>
            )}

            {!loading && !active && (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-400">
                Enter a threshold % and number of matches to display results.
              </div>
            )}

            {!loading && active && (
              <>
                <ResultsTable
                  rows={rows}
                  allRows={payload?.rows}
                  criteria={criteria}
                />
                <HeadToHeadTable
                  rows={rows}
                  criteria={criteria}
                  from={upcomingFrom}
                />
                <HeadToHeadTable
                  rows={rows}
                  allRows={payload?.rows}
                  criteria={criteria}
                  daysAhead={days}
                  from={upcomingFrom}
                  showAllMatchesOfDay={showAllMatchesOfDay}
                  scope="season"
                />
              </>
            )}

            <footer className="pt-4 text-center text-xs text-slate-400">
              Green = qualifies (≥ threshold, and beats market when odds exist).
              Circles show latest-5 results. Form badges show the last 5 results
              (oldest → newest): green W = win, grey D = draw, red L = loss.
              Teams may appear in multiple leagues.
            </footer>
          </div>
        </div>
      </div>

      <div className="mobile-app-shell lg:hidden">
        <MobileAppView
          payload={payload}
          loading={loading}
          error={error}
          criteria={criteria}
          onChange={setCriteria}
          onReset={resetCriteria}
          resultCount={rows.length}
          active={active}
          daysAhead={daysAhead}
          days={days}
          onDaysAheadChange={setDaysAhead}
          upcomingFrom={upcomingFrom}
          onUpcomingFromChange={setUpcomingFrom}
          showAllMatchesOfDay={showAllMatchesOfDay}
          onShowAllMatchesOfDayChange={setShowAllMatchesOfDay}
          rows={rows}
          allRows={payload?.rows}
        />
      </div>
    </div>
  );
}
