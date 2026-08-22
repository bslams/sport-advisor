import { useMemo, useState } from 'react';
import { CriteriaPanel } from './components/CriteriaPanel';
import { ResultsTable } from './components/ResultsTable';
import { useScanData } from './lib/useScanData';
import { ScanCriteria } from '../shared/types';
import {
  DEFAULT_CRITERIA,
  criteriaAreActive,
  rowQualifies,
} from '../shared/stats';

export default function App() {
  const { payload, loading, refresh, refreshing } = useScanData();
  const [criteria, setCriteria] = useState<ScanCriteria>(DEFAULT_CRITERIA);

  const active = criteriaAreActive(criteria);

  const rows = useMemo(() => {
    if (!payload || !active) return [];
    return payload.rows.filter((r) => rowQualifies(r, criteria));
  }, [payload, criteria, active]);

  const clearInputs = () =>
    setCriteria({ ...criteria, threshold: NaN, lastN: NaN });

  return (
    <div className="mx-auto max-w-[1400px] px-3 py-6 sm:px-6">
      <header className="mb-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">⚽ Sport Advisor</h1>
            <p className="text-sm text-slate-500">
              Scan of top-league fixtures starting within the next 7 days.{' '}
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
          <button
            onClick={refresh}
            disabled={refreshing}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
          >
            {refreshing ? 'Fetching latest…' : '↻ Fetch latest data'}
          </button>
        </div>
      </header>

      <div className="space-y-6">
        <CriteriaPanel
          criteria={criteria}
          onChange={setCriteria}
          onClear={clearInputs}
          resultCount={rows.length}
          active={active}
        />

        {loading && (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-slate-400">
            Loading match data…
          </div>
        )}

        {!loading && !active && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-400">
            Enter a threshold % and number of matches to display results.
          </div>
        )}

        {!loading && active && (
          <ResultsTable rows={rows} criteria={criteria} />
        )}

        <footer className="pt-4 text-center text-xs text-slate-400">
          Green = qualifies (≥ threshold, and beats market when odds exist).
          Circles show latest-5 results. Teams may appear in multiple leagues.
        </footer>
      </div>
    </div>
  );
}

