import { readPayload, writePayload } from './cache';
import { buildPayloadFromApi, PlanRestrictedError } from './apiFootball';
import { buildPayloadFromFootballData } from './footballData';
import { buildPayloadFromTheSportsDb } from './theSportsDb';
import { buildMockPayload } from '../../shared/mockData';
import { currentSeason, LEAGUE_IDS } from '../../shared/leagues';
import type { ScanPayload } from '../../shared/types';

/**
 * Builds a fresh payload from the best available live source:
 * 1. API-Football (all 18 leagues) if API_FOOTBALL_KEY is set — but its FREE
 *    plan only allows seasons 2022–2024, so the current season yields a
 *    PlanRestrictedError; we then fall through to:
 * 2. football-data.org (major EU leagues, current season on the free tier) if
 *    FOOTBALL_DATA_KEY is set, then
 * 3. TheSportsDB (free backup) fills any of the 18 leagues still missing —
 *    and acts as the whole route if the above produced nothing.
 * 4. deterministic mock data as the final fallback.
 * The Odds API enriches market-implied % when ODDS_API_KEY is set.
 */
async function buildLive(now: Date): Promise<ScanPayload> {
  let primary: ScanPayload | null = null;

  if (process.env.API_FOOTBALL_KEY) {
    try {
      const payload = await buildPayloadFromApi(now);
      if (payload.rows.length > 0) primary = payload;
      else console.warn('[data] API-Football returned 0 rows; trying fallbacks');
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

  if (!primary && process.env.FOOTBALL_DATA_KEY) {
    const payload = await buildPayloadFromFootballData(now);
    if (payload.rows.length > 0) primary = payload;
    else console.warn('[data] football-data returned 0 rows; trying TheSportsDB');
  }

  // TheSportsDB is always available (defaults to the public "123" key). Use it
  // to fill leagues the primary source didn't cover, or as the whole route.
  const coveredLeagues = new Set(primary?.rows.map((r) => r.leagueId) ?? []);
  const missingLeagues = LEAGUE_IDS.filter((id) => !coveredLeagues.has(id));

  if (missingLeagues.length > 0) {
    try {
      const backup = await buildPayloadFromTheSportsDb(now, missingLeagues);
      if (backup.rows.length > 0) {
        if (!primary) return backup;
        console.warn(
          `[data] TheSportsDB filled ${backup.rows.length} rows for ${missingLeagues.length} missing league(s)`,
        );
        return {
          ...primary,
          rows: [...primary.rows, ...backup.rows],
        };
      }
    } catch (err) {
      console.error('[data] TheSportsDB backup failed', err);
    }
  }

  if (primary) return primary;
  return buildMockPayload(currentSeason(now));
}

/**
 * Returns the payload to serve to the frontend:
 * 1. cached payload (refreshed by the daily cron), else
 * 2. a live build (TheSportsDB is always available), else
 * 3. deterministic mock data so the app is always usable.
 */
export async function getPayload(): Promise<ScanPayload> {
  const cached = await readPayload();
  if (cached) return cached;

  try {
    const fresh = await buildLive(new Date());
    await writePayload(fresh);
    return fresh;
  } catch (err) {
    console.error('[data] live build failed, falling back to mock', err);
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
