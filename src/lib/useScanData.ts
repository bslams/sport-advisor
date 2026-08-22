import { useEffect, useState } from 'react';
import type { ScanPayload } from '../../shared/types';
import { buildMockPayload } from '../../shared/mockData';
import { currentSeason } from '../../shared/leagues';

interface State {
  payload: ScanPayload | null;
  loading: boolean;
  error: string | null;
}

interface UseScanData extends State {
  /** Force the backend to fetch the latest data, then reload. */
  refresh: () => Promise<void>;
  refreshing: boolean;
}

export function useScanData(): UseScanData {
  const [state, setState] = useState<State>({
    payload: null,
    loading: true,
    error: null,
  });
  const [refreshing, setRefreshing] = useState(false);

  const load = async () => {
    try {
      const res = await fetch('/api/scan');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as ScanPayload;
      setState({ payload, loading: false, error: null });
    } catch (err) {
      // Dev fallback: plain `npm run dev` (no API server) → show mock data.
      console.warn('[useScanData] /api/scan unavailable, using mock data', err);
      setState({
        payload: buildMockPayload(currentSeason()),
        loading: false,
        error: null,
      });
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!cancelled) await load();
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await fetch('/api/refresh');
      await load();
    } catch (err) {
      console.warn('[useScanData] refresh failed', err);
    } finally {
      setRefreshing(false);
    }
  };

  return { ...state, refresh, refreshing };
}

