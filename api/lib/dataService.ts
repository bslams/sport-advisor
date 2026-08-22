import { readPayload, writePayload } from './cache';
import { buildPayloadFromApi } from './apiFootball';
import { buildMockPayload } from '../../shared/mockData';
import { currentSeason } from '../../shared/leagues';
import type { ScanPayload } from '../../shared/types';

/**
 * Returns the payload to serve to the frontend:
 * 1. cached payload (refreshed by the daily cron), else
 * 2. a live build if an API key exists (and caches it), else
 * 3. deterministic mock data so the app is always usable.
 */
export async function getPayload(): Promise<ScanPayload> {
  const cached = await readPayload();
  if (cached) return cached;

  if (process.env.API_FOOTBALL_KEY) {
    try {
      const fresh = await buildPayloadFromApi();
      await writePayload(fresh);
      return fresh;
    } catch (err) {
      console.error('[data] live build failed, falling back to mock', err);
    }
  }

  return buildMockPayload(currentSeason());
}

/** Full refresh used by the daily cron. Falls back to mock if API fails. */
export async function refreshPayload(now = new Date()): Promise<ScanPayload> {
  let payload: ScanPayload;
  if (process.env.API_FOOTBALL_KEY) {
    try {
      payload = await buildPayloadFromApi(now);
    } catch (err) {
      console.error('[data] refresh live build failed, using mock', err);
      payload = buildMockPayload(currentSeason(now));
    }
  } else {
    payload = buildMockPayload(currentSeason(now));
  }
  await writePayload(payload);
  return payload;
}

