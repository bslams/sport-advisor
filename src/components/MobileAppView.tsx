import { useState } from 'react';
import { ScanCriteria, ScanPayload, TeamStatRow } from '../../shared/types';
import { MobileCriteriaPanel } from './MobileCriteriaPanel';
import { MobileHeadToHeadCards } from './MobileHeadToHeadCards';
import { MobileResultsCards } from './MobileResultsCards';

interface Props {
  payload: ScanPayload | null;
  loading: boolean;
  error: string | null;
  criteria: ScanCriteria;
  onChange: (next: ScanCriteria) => void;
  onReset: () => void;
  resultCount: number;
  active: boolean;
  daysAhead: number;
  days: number;
  onDaysAheadChange: (next: number) => void;
  upcomingFrom: Date;
  onUpcomingFromChange: (next: Date) => void;
  showAllMatchesOfDay: boolean;
  onShowAllMatchesOfDayChange: (next: boolean) => void;
  rows: TeamStatRow[];
  allRows?: TeamStatRow[];
}

export function MobileAppView({
  payload,
  loading,
  error,
  criteria,
  onChange,
  onReset,
  resultCount,
  active,
  daysAhead,
  days,
  onDaysAheadChange,
  upcomingFrom,
  onUpcomingFromChange,
  showAllMatchesOfDay,
  onShowAllMatchesOfDayChange,
  rows,
  allRows,
}: Props) {
  const [showSearchResults, setShowSearchResults] = useState(true);

  return (
    <div className="mx-auto max-w-xl sm:max-w-2xl">
      <header>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-bold tracking-tight">
              ⚽ Sport Advisor
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              Mobile match stats scanner
            </p>
          </div>
          <span className="shrink-0 rounded-full bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white">
            Mobile
          </span>
        </div>
        <p className="mt-3 text-sm leading-6 text-slate-600">
          Fixtures starting within the next {days} calendar day
          {days === 1 ? '' : 's'} (today
          {days > 1 ? ` + next ${days - 1}` : ''}).
        </p>
        {payload && (
          <p className="mt-1 break-words text-xs leading-5 text-slate-400">
            Source: <strong>{payload.source}</strong> · Season {payload.season} ·
            Updated{' '}
            {new Date(payload.generatedAt).toLocaleString('en-GB', {
              timeZone: 'Asia/Bangkok',
            })}
          </p>
        )}
      </header>

      <div className="mt-5 space-y-5">
        <MobileCriteriaPanel
          criteria={criteria}
          onChange={onChange}
          onReset={onReset}
          resultCount={resultCount}
          active={active}
          daysAhead={daysAhead}
          onDaysAheadChange={onDaysAheadChange}
          upcomingFrom={upcomingFrom}
          onUpcomingFromChange={onUpcomingFromChange}
          showAllMatchesOfDay={showAllMatchesOfDay}
          onShowAllMatchesOfDayChange={onShowAllMatchesOfDayChange}
        />

        {loading && (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-400 shadow-sm">
            Loading match data…
          </div>
        )}
        {!loading && error && (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center text-sm text-red-700 shadow-sm">
            Real match data is unavailable: {error}
          </div>
        )}

        {!loading && !active && (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-400 shadow-sm">
            Enter a threshold % and number of matches to display results.
          </div>
        )}

        {!loading && active && (
          <div className="space-y-5">
            <section
              aria-labelledby="mobile-search-results-group"
              className="overflow-hidden rounded-2xl border border-sky-200 bg-white shadow-sm"
            >
              <button
                type="button"
                onClick={() => setShowSearchResults((visible) => !visible)}
                aria-controls="mobile-results-content"
                aria-expanded={showSearchResults}
                className="flex w-full cursor-pointer items-center justify-between gap-3 border-b border-sky-200 bg-sky-50/70 p-4 text-left hover:bg-sky-100 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-sky-300"
              >
                <span className="min-w-0">
                  <span
                    id="mobile-search-results-group"
                    role="heading"
                    aria-level={2}
                    className="block font-semibold text-sky-950"
                  >
                    Search Results
                  </span>
                  <span className="mt-1 block text-xs text-slate-500">
                    {showSearchResults
                      ? 'Hide qualifying team cards to jump to shared recommendations.'
                      : 'Qualifying team cards are hidden.'}
                  </span>
                </span>
                <span className="min-h-11 shrink-0 rounded-xl border border-sky-300 px-3 py-2 text-xs font-semibold text-sky-800">
                  {showSearchResults ? 'Hide' : 'Show'}
                </span>
              </button>

              <div
                id="mobile-results-content"
                className="p-4"
                hidden={!showSearchResults}
              >
                <MobileResultsCards
                  rows={rows}
                  allRows={allRows ?? rows}
                  criteria={criteria}
                />
              </div>
            </section>

            <MobileHeadToHeadCards
              rows={rows}
              criteria={criteria}
              from={upcomingFrom}
              showAllMatchesOfDay={showAllMatchesOfDay}
            />
            <MobileHeadToHeadCards
              rows={rows}
              allRows={allRows}
              criteria={criteria}
              daysAhead={days}
              from={upcomingFrom}
              showAllMatchesOfDay={showAllMatchesOfDay}
              scope="season"
            />
          </div>
        )}

        <footer className="border-t border-slate-200 pt-4 text-xs leading-5 text-slate-400">
          Green = qualifies (≥ threshold, and beats market when odds exist).
          Circles show latest-5 results. Form badges show the last 5 results
          (oldest → newest): green W = win, grey D = draw, red L = loss.
          Teams may appear in multiple leagues.
        </footer>
      </div>
    </div>
  );
}
