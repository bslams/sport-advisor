import { useState } from 'react';
import {
  METRIC_KEYS,
  METRIC_LABELS,
  CombinedMetricKey,
  COMBINED_METRIC_LABELS,
  ScanCriteria,
} from '../../shared/types';

interface Props {
  criteria: ScanCriteria;
  onChange: (next: ScanCriteria) => void;
  onReset: () => void;
  resultCount: number;
  active: boolean;
  daysAhead: number;
  onDaysAheadChange: (next: number) => void;
  upcomingFrom: Date;
  onUpcomingFromChange: (next: Date) => void;
  showAllMatchesOfDay: boolean;
  onShowAllMatchesOfDayChange: (next: boolean) => void;
}

export function MobileCriteriaPanel({
  criteria,
  onChange,
  onReset,
  resultCount,
  active,
  daysAhead,
  onDaysAheadChange,
  upcomingFrom,
  onUpcomingFromChange,
  showAllMatchesOfDay,
  onShowAllMatchesOfDayChange,
}: Props) {
  const [showFilters, setShowFilters] = useState(true);
  const enabledMetricCount = METRIC_KEYS.filter(
    (key) => criteria.enabledMetrics[key],
  ).length;
  const combinedKeys = Object.keys(
    COMBINED_METRIC_LABELS,
  ) as CombinedMetricKey[];
  const enabledCombinedMetricCount = combinedKeys.filter(
    (key) => criteria.enabledCombinedMetrics[key],
  ).length;
  const allMetricsEnabled =
    enabledMetricCount === METRIC_KEYS.length &&
    enabledCombinedMetricCount === combinedKeys.length;

  return (
    <section
      aria-labelledby="mobile-scan-filters"
      className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
    >
      <button
        type="button"
        onClick={() => setShowFilters((visible) => !visible)}
        aria-controls="mobile-scan-filters-content"
        aria-expanded={showFilters}
        className="flex w-full cursor-pointer items-center justify-between gap-3 border-b border-sky-200 bg-sky-50/70 p-4 text-left hover:bg-sky-100 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-sky-300"
      >
        <span className="min-w-0">
          <span
            id="mobile-scan-filters"
            role="heading"
            aria-level={2}
            className="block font-semibold text-sky-950"
          >
            Scan filters
          </span>
          <span className="mt-1 block text-xs leading-5 text-slate-500">
            Find teams that meet at least one enabled condition.
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
            {active ? `${resultCount} teams` : 'Set criteria'}
          </span>
          <span className="min-h-11 rounded-xl border border-sky-300 px-3 py-2 text-xs font-semibold text-sky-800">
            {showFilters ? 'Hide' : 'Show'}
          </span>
        </span>
      </button>

      <div
        id="mobile-scan-filters-content"
        className="p-4"
        hidden={!showFilters}
      >
        <div className="grid grid-cols-1 gap-3">
          <label className="min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Upcoming from
            </span>
            <input
              id="mobile-upcoming-from"
              type="date"
              value={`${upcomingFrom.getFullYear()}-${String(upcomingFrom.getMonth() + 1).padStart(2, '0')}-${String(upcomingFrom.getDate()).padStart(2, '0')}`}
              onChange={(event) => {
                if (!event.currentTarget.value) return;
                const [year, month, day] = event.currentTarget.value
                  .split('-')
                  .map(Number);
                if (![year, month, day].every(Number.isFinite)) return;
                const next = new Date(upcomingFrom);
                const isSameLocalDate =
                  next.getFullYear() === year &&
                  next.getMonth() === month - 1 &&
                  next.getDate() === day;
                next.setFullYear(year, month - 1, day);
                if (!isSameLocalDate) next.setHours(0, 0, 0, 0);
                onUpcomingFromChange(next);
              }}
              className="mt-1 block min-h-11 min-w-0 max-w-full w-full rounded-xl border border-slate-300 px-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-100"
            />
            <span className="mt-1 block text-xs leading-4 text-slate-400">
              Uses the screen load time by default.
            </span>
          </label>

          <label className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700">
            <input
              id="mobile-show-all-matches-of-day"
              type="checkbox"
              checked={showAllMatchesOfDay}
              onChange={(event) =>
                onShowAllMatchesOfDayChange(event.currentTarget.checked)
              }
              className="h-5 w-5 shrink-0 accent-emerald-600"
            />
            <span>Show all matches of the day</span>
          </label>

          <label className="min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Threshold %
            </span>
            <input
              id="mobile-threshold"
              type="number"
              min={0}
              max={100}
              value={Number.isNaN(criteria.threshold) ? '' : criteria.threshold}
              onChange={(event) =>
                onChange({
                  ...criteria,
                  threshold: event.currentTarget.valueAsNumber,
                })
              }
              placeholder="90"
              className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-base focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-100"
            />
          </label>

          <label className="min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Days ahead
            </span>
            <input
              id="mobile-days-ahead"
              type="number"
              min={1}
              max={7}
              value={Number.isNaN(daysAhead) ? '' : daysAhead}
              onChange={(event) =>
                onDaysAheadChange(event.currentTarget.valueAsNumber)
              }
              placeholder="2"
              className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-base focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-100"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="min-w-0">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Latest matches (N)
              </span>
              <input
                id="mobile-last-n"
                type="number"
                min={1}
                max={50}
                value={Number.isNaN(criteria.lastN) ? '' : criteria.lastN}
                onChange={(event) =>
                  onChange({
                    ...criteria,
                    lastN: event.currentTarget.valueAsNumber,
                  })
                }
                placeholder="10"
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-base focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-100"
              />
            </label>

            <label className="min-w-0">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Minimum matches
              </span>
              <input
                id="mobile-min-matches"
                type="number"
                min={0}
                value={
                  Number.isNaN(criteria.minMatchesPlayed)
                    ? ''
                    : criteria.minMatchesPlayed
                }
                onChange={(event) =>
                  onChange({
                    ...criteria,
                    minMatchesPlayed: event.currentTarget.valueAsNumber,
                  })
                }
                placeholder="3"
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-base focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-100"
              />
            </label>
          </div>

          <p className="text-xs leading-5 text-slate-400">
            Blank Latest matches uses all current-season matches. Minimum
            matches applies to each team.
          </p>
        </div>

        <details className="mt-4 rounded-xl border border-slate-200">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-medium text-slate-700 [&::-webkit-details-marker]:hidden">
            <span>Advanced filters and scan conditions</span>
            <span className="shrink-0 text-xs text-slate-400">
              {enabledMetricCount + enabledCombinedMetricCount}/
              {METRIC_KEYS.length + combinedKeys.length} enabled
            </span>
          </summary>

          <div className="space-y-4 border-t border-slate-100 p-3">
            <fieldset>
              <legend className="text-sm font-semibold text-slate-700">
                Scan conditions (OR)
              </legend>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...criteria,
                    enabledMetrics: METRIC_KEYS.reduce(
                      (enabled, key) => ({
                        ...enabled,
                        [key]: !allMetricsEnabled,
                      }),
                      {} as ScanCriteria['enabledMetrics'],
                    ),
                    enabledCombinedMetrics: combinedKeys.reduce(
                      (enabled, key) => ({
                        ...enabled,
                        [key]: !allMetricsEnabled,
                      }),
                      {} as ScanCriteria['enabledCombinedMetrics'],
                    ),
                  })
                }
                className="mt-2 min-h-11 w-full rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-100"
              >
                {allMetricsEnabled
                  ? 'Uncheck all conditions'
                  : 'Check all conditions'}
              </button>
              <div className="mt-2 grid gap-2">
                {METRIC_KEYS.map((key) => (
                  <label
                    key={key}
                    className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700"
                  >
                    <input
                      type="checkbox"
                      checked={criteria.enabledMetrics[key]}
                      onChange={(event) =>
                        onChange({
                          ...criteria,
                          enabledMetrics: {
                            ...criteria.enabledMetrics,
                            [key]: event.currentTarget.checked,
                          },
                        })
                      }
                      className="h-5 w-5 shrink-0 accent-emerald-600"
                    />
                    <span>{METRIC_LABELS[key]}</span>
                  </label>
                ))}
                {combinedKeys.map((key) => (
                  <label
                    key={key}
                    className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700"
                  >
                    <input
                      type="checkbox"
                      checked={criteria.enabledCombinedMetrics[key]}
                      onChange={(event) =>
                        onChange({
                          ...criteria,
                          enabledCombinedMetrics: {
                            ...criteria.enabledCombinedMetrics,
                            [key]: event.currentTarget.checked,
                          },
                        })
                      }
                      className="h-5 w-5 shrink-0 accent-emerald-600"
                    />
                    <span>{COMBINED_METRIC_LABELS[key]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        </details>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={onReset}
            className="min-h-11 w-full rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-100"
          >
            Reset default
          </button>
          <p className="text-center text-xs text-slate-400">
            {active
              ? `${resultCount} qualifying team${resultCount === 1 ? '' : 's'}`
              : 'Enter a threshold to scan'}
          </p>
        </div>
      </div>
    </section>
  );
}
