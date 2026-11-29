import { useEffect, useState } from 'react';
import type { ScanPayload } from '../../shared/types';
import { decodeScanPayload, type EncodedScanPayload } from '../../shared/payloadCodec';

interface State {
  payload: ScanPayload | null;
  loading: boolean;
  error: string | null;
}

type UseScanData = State;

export function useScanData(): UseScanData {
  const [state, setState] = useState<State>({
    payload: null,
    loading: true,
    error: null,
  });

  const load = async () => {
    try {
      const res = await fetch('/api/scan', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = decodeScanPayload((await res.json()) as ScanPayload | EncodedScanPayload);
      setState({ payload, loading: false, error: null });
    } catch (err) {
      console.error('[useScanData] unable to load real scan data', err);
      setState({
        payload: null,
        loading: false,
        error: err instanceof Error ? err.message : 'Unable to load scan data',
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

  return state;
}
