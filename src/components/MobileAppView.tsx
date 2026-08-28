import { ScanCriteria, ScanPayload, TeamStatRow } from '../../shared/types';
import { MobileCriteriaPanel } from './MobileCriteriaPanel';
import { MobileHeadToHeadCards } from './MobileHeadToHeadCards';
import { MobileResultsCards } from './MobileResultsCards';

interface Props {
  payload: ScanPayload | null;
  loading: boolean;
  criteria: ScanCriteria;
  onChange: (next: ScanCriteria) => void;
  onClear: () => void;
  resultCount: number;
  active: boolean;
  daysAhead: number;
  days: number;
  onDaysAheadChange: (next: number) => void;
  rows: TeamStatRow[];
  allRows?: TeamStatRow[];
}

export function MobileAppView({
  payload,
  loading,
  criteria,
  onChange,
  onClear,
  resultCount,
  active,
  daysAhead,
  days,
  onDaysAheadChange,
  rows,
  allRows,
}: Props) {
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
          onClear={onClear}
          resultCount={resultCount}
          active={active}
          daysAhead={daysAhead}
          onDaysAheadChange={onDaysAheadChange}
        />

        {loading && (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-400 shadow-sm">
            Loading match data…
          </div>
        )}

        {!loading && !active && (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-400 shadow-sm">
            Enter a threshold % and number of matches to display results.
          </div>
        )}

        {!loading && active && (
          <div className="space-y-5">
            <MobileResultsCards rows={rows} criteria={criteria} />
            <MobileHeadToHeadCards rows={rows} criteria={criteria} />
            <MobileHeadToHeadCards
              rows={rows}
              allRows={allRows}
              criteria={criteria}
              daysAhead={days}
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
