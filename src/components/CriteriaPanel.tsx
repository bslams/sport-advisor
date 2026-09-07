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

export function CriteriaPanel({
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
  return (
    <div className="sticky top-0 z-40 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-slate-700">
            Upcoming from
          </span>
          <input
            type="date"
            value={`${upcomingFrom.getFullYear()}-${String(upcomingFrom.getMonth() + 1).padStart(2, '0')}-${String(upcomingFrom.getDate()).padStart(2, '0')}`}
            onChange={(e) => {
              if (!e.target.value) return;
              const [year, month, day] = e.target.value.split('-').map(Number);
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
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
          />
          <span className="text-xs text-slate-400">
            Defaults to the screen load time.
          </span>
        </label>

        <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={showAllMatchesOfDay}
            onChange={(e) => onShowAllMatchesOfDayChange(e.target.checked)}
            className="h-4 w-4 accent-emerald-600"
          />
          <span>Show all matches of the day</span>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-slate-700">
            Qualify threshold %
          </span>
          <input
            type="number"
            min={0}
            max={100}
            value={Number.isNaN(criteria.threshold) ? '' : criteria.threshold}
            onChange={(e) =>
              onChange({ ...criteria, threshold: e.target.valueAsNumber })
            }
            placeholder="e.g. 90"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-slate-700">
            Stat Latest matches (N)
          </span>
          <input
            type="number"
            min={1}
            max={50}
            value={Number.isNaN(criteria.lastN) ? '' : criteria.lastN}
            onChange={(e) =>
              onChange({ ...criteria, lastN: e.target.valueAsNumber })
            }
            placeholder="e.g. 10"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
          />
          <span className="text-xs text-slate-400">
            Leave blank to use all current-season matches.
          </span>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-slate-700">
            Minimum completed matches
          </span>
          <input
            type="number"
            min={0}
            value={
              Number.isNaN(criteria.minMatchesPlayed) ? '' : criteria.minMatchesPlayed
            }
            onChange={(e) =>
              onChange({ ...criteria, minMatchesPlayed: e.target.valueAsNumber })
            }
            placeholder="e.g. 3"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
          />
          <span className="text-xs text-slate-400">
            Only teams with at least this many completed current-season matches.
          </span>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-slate-700">
            Upcoming within (days)
          </span>
          <input
            type="number"
            min={1}
            max={7}
            value={Number.isNaN(daysAhead) ? '' : daysAhead}
            onChange={(e) => onDaysAheadChange(e.target.valueAsNumber)}
            placeholder="e.g. 2"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
          />
          <span className="text-xs text-slate-400">Max 7 — the backend only fetches fixtures that far ahead.</span>
        </label>

        <div className="flex items-end">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onReset}
              className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-100"
            >
              Reset default
            </button>
          </div>
        </div>

        <div className="flex items-end justify-end text-sm text-slate-500">
          {active ? `${resultCount} team(s) qualify` : 'Enter criteria to scan'}
        </div>
      </div>

      <fieldset className="mt-4">
        <legend className="text-sm font-medium text-slate-700">
          Scan conditions (OR — any match qualifies)
        </legend>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => {
              const allOn =
                METRIC_KEYS.every((k) => criteria.enabledMetrics[k]) &&
                Object.keys(criteria.enabledCombinedMetrics).every(
                  (k) => criteria.enabledCombinedMetrics[k as CombinedMetricKey],
                );
              onChange({
                ...criteria,
                enabledMetrics: METRIC_KEYS.reduce(
                  (acc, k) => ({ ...acc, [k]: !allOn }),
                  {} as ScanCriteria['enabledMetrics'],
                ),
                enabledCombinedMetrics: Object.keys(
                  criteria.enabledCombinedMetrics,
                ).reduce(
                  (acc, k) => ({
                    ...acc,
                    [k]: !allOn,
                  }),
                  {} as ScanCriteria['enabledCombinedMetrics'],
                ),
              });
            }}
            className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-700 hover:bg-emerald-100"
          >
            {METRIC_KEYS.every((k) => criteria.enabledMetrics[k])
              ? 'Uncheck all'
              : 'Check all'}
          </button>
          {METRIC_KEYS.map((k) => (
            <label
              key={k}
              className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
            >
              <input
                type="checkbox"
                checked={criteria.enabledMetrics[k]}
                onChange={(e) =>
                  onChange({
                    ...criteria,
                    enabledMetrics: {
                      ...criteria.enabledMetrics,
                      [k]: e.target.checked,
                    },
                  })
                }
                className="h-4 w-4 accent-emerald-600"
              />
              {METRIC_LABELS[k]}
            </label>
          ))}
          {(Object.keys(COMBINED_METRIC_LABELS) as CombinedMetricKey[]).map((k) => (
            <label
              key={k}
              className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
            >
              <input
                type="checkbox"
                checked={criteria.enabledCombinedMetrics[k]}
                onChange={(e) =>
                  onChange({
                    ...criteria,
                    enabledCombinedMetrics: {
                      ...criteria.enabledCombinedMetrics,
                      [k]: e.target.checked,
                    },
                  })
                }
                className="h-4 w-4 accent-emerald-600"
              />
              {COMBINED_METRIC_LABELS[k]}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
