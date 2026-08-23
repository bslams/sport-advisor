import { readPayload, writePayload } from './cache.js';
import { buildPayloadFromApi, PlanRestrictedError } from './apiFootball.js';
import { buildPayloadFromFootballData } from './footballData.js';
import {
  buildPayloadFromFootballDataCoUk,
  FDCOUK_SUPPORTED_LEAGUE_IDS,
} from './footballDataCoUk.js';
import { buildPayloadFromTheSportsDb } from './theSportsDb.js';
import { buildMockPayload } from '../../shared/mockData.js';
import { currentSeason, LEAGUE_IDS } from '../../shared/leagues.js';
import type { ScanPayload } from '../../shared/types.js';

/**
 * Builds a fresh payload from the best available live source:
 * 1. API-Football (all 18 leagues) if API_FOOTBALL_KEY is set — but its FREE
 *    plan only allows seasons 2022–2024, so the current season yields a
 *    PlanRestrictedError; we then fall through to:
 * 2. football-data.org (major EU leagues, current season on the free tier) if
 *    FOOTBALL_DATA_KEY is set, then
 * 3. football-data.co.uk (free, no key) supplies real HALF-TIME goals for
 *    Scotland + Turkey — the two fallback leagues TheSportsDB can't give
 *    first-half data for (so "Score in 1st-half" / "No clean sheet 1st-half"
 *    stop being blank there), then
 * 4. TheSportsDB (free backup) fills any of the 18 leagues still missing —
 *    and acts as the whole route if the above produced nothing.
 * 5. deterministic mock data as the final fallback.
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

  // football-data.co.uk (free, no key): real half-time goals for Scotland +
  // Turkey, which TheSportsDB can't supply — so their 1st-half metrics aren't
  // blank. Only fill these leagues if a higher-priority source didn't already.
  const fdcoukTargets = FDCOUK_SUPPORTED_LEAGUE_IDS.filter(
    (id) => !(primary?.rows.some((r) => r.leagueId === id) ?? false),
  );
  if (fdcoukTargets.length > 0) {
    try {
      const fdcouk = await buildPayloadFromFootballDataCoUk(now, fdcoukTargets);
      if (fdcouk.rows.length > 0) {
        if (!primary) primary = fdcouk;
        else primary = { ...primary, rows: [...primary.rows, ...fdcouk.rows] };
      }
    } catch (err) {
      console.error('[data] football-data.co.uk failed', err);
    }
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
 * Returns the payload to serve to the frontend.
 *
 * IMPORTANT: this never fetches from live sources. Live data is only ever
 * built by the daily cron job (`refreshPayload`, triggered by
 * `api/cron/daily`), which stores the result in the cache. Every page load /
 * `/api/scan` call just reads whatever was last stored there, so the app
 * loads instantly and never re-scans on every visit.
 * Falls back to deterministic mock data only if nothing has been cached yet
 * (e.g. right after first deploy, before the cron has run once).
 */
export async function getPayload(): Promise<ScanPayload> {
  const cached = await readPayload();
  if (cached) return cached;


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
