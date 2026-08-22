import { useEffect, useState } from 'react';
import type { ScanPayload } from '../../shared/types';
import { buildMockPayload } from '../../shared/mockData';
import { currentSeason } from '../../shared/leagues';

interface State {
  payload: ScanPayload | null;
  loading: boolean;
  error: string | null;
}

export function useScanData(): State {
  const [state, setState] = useState<State>({
    payload: null,
    loading: true,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch('/api/scan');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as ScanPayload;
        if (!cancelled) setState({ payload, loading: false, error: null });
      } catch (err) {
        // Dev fallback: `npm run dev` has no serverless API, so show mock data.
        console.warn('[useScanData] /api/scan unavailable, using mock data', err);
        if (!cancelled) {
          setState({
            payload: buildMockPayload(currentSeason()),
            loading: false,
            error: null,
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}

