import { readPayload, writePayload } from './cache';
import { buildPayloadFromApi, PlanRestrictedError } from './apiFootball';
import { buildPayloadFromFootballData } from './footballData';
import { buildMockPayload } from '../../shared/mockData';
import { currentSeason } from '../../shared/leagues';
import type { ScanPayload } from '../../shared/types';

/**
 * Builds a fresh payload from the best available live source:
 * 1. API-Football (all 18 leagues) if API_FOOTBALL_KEY is set — but its FREE
 *    plan only allows seasons 2022–2024, so the current season yields a
 *    PlanRestrictedError; we then fall through to:
 * 2. football-data.org (major EU leagues, current season on the free tier) if
 *    FOOTBALL_DATA_KEY is set, else
 * 3. deterministic mock data.
 * The Odds API enriches market-implied % when ODDS_API_KEY is set.
 */
async function buildLive(now: Date): Promise<ScanPayload> {
  if (process.env.API_FOOTBALL_KEY) {
    try {
      const payload = await buildPayloadFromApi(now);
      if (payload.rows.length > 0) return payload;
      console.warn('[data] API-Football returned 0 rows; trying fallbacks');
    } catch (err) {
      if (err instanceof PlanRestrictedError) {
        console.warn(
          `[data] API-Football plan restricted (${err.message}); trying fallbacks`,
        );
      } else {
        throw err;
      }
    }
  }
  if (process.env.FOOTBALL_DATA_KEY) {
    const payload = await buildPayloadFromFootballData(now);
    if (payload.rows.length > 0) return payload;
    console.warn('[data] football-data returned 0 rows; using mock');
  }
  return buildMockPayload(currentSeason(now));
}

/**
 * Returns the payload to serve to the frontend:
 * 1. cached payload (refreshed by the daily cron), else
 * 2. a live build if a provider key exists (and caches it), else
 * 3. deterministic mock data so the app is always usable.
 */
export async function getPayload(): Promise<ScanPayload> {
  const cached = await readPayload();
  if (cached) return cached;

  if (process.env.API_FOOTBALL_KEY || process.env.FOOTBALL_DATA_KEY) {
    try {
      const fresh = await buildLive(new Date());
      await writePayload(fresh);
      return fresh;
    } catch (err) {
      console.error('[data] live build failed, falling back to mock', err);
    }
  }

  return buildMockPayload(currentSeason());
}

/** Full refresh used by the daily cron. Falls back to mock if the live build fails. */
export async function refreshPayload(now = new Date()): Promise<ScanPayload> {
  let payload: ScanPayload;
  try {
    payload = await buildLive(now);
  } catch (err) {
    console.error('[data] refresh live build failed, using mock', err);
    payload = buildMockPayload(currentSeason(now));
  }
  await writePayload(payload);
  return payload;
}

