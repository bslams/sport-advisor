import {
  mergeNormalizedMatchCache,
  readNormalizedMatchCache,
  readPayload,
  writeNormalizedMatchCache,
  writePayload,
} from './cache.js';
import { buildPayloadFromApi, PlanRestrictedError } from './apiFootball.js';
import { buildPayloadFromFootballData } from './footballData.js';
import {
  buildPayloadFromFootballDataCoUk,
  FDCOUK_SUPPORTED_LEAGUE_IDS,
} from './footballDataCoUk.js';
import { buildPayloadFromTheSportsDb } from './theSportsDb.js';
import { buildMockPayload } from '../../shared/mockData.js';
import {
  currentSeason,
  isUefaLeague,
  LEAGUE_IDS,
  UEFA_LEAGUE_IDS,
} from '../../shared/leagues.js';
import type {
  CompetitionPhase,
  DataSource,
  ScanPayload,
  TeamStatRow,
} from '../../shared/types.js';

function tagPayloadSource(payload: ScanPayload): ScanPayload {
  return {
    ...payload,
    rows: payload.rows.map((row) => ({ ...row, dataSource: payload.source })),
  };
}

function rowPhase(row: TeamStatRow): CompetitionPhase {
  return row.nextFixture?.phase ?? 'main';
}

/**
 * Builds a fresh payload from the best available live source:
 * 1. API-Football (all 32 leagues/competitions) if API_FOOTBALL_KEY is set — but its FREE
 *    plan only allows seasons 2022–2024, so the current season yields a
 *    PlanRestrictedError; we then fall through to:
 * 2. football-data.org (major EU leagues, current season on the free tier) if
 *    FOOTBALL_DATA_KEY is set, then
 * 3. football-data.co.uk (free, no key) supplies real HALF-TIME goals for
 *    Scotland + Turkey — the two fallback leagues TheSportsDB can't give
 *    first-half data for (so "Score in 1st-half" / "No clean sheet 1st-half"
 *    stop being blank there), then
 * 4. TheSportsDB (free backup) fills any of the 32 leagues/competitions still missing —
 *    and acts as the whole route if the above produced nothing.
 * 5. deterministic mock data as the final fallback.
 * The Odds API enriches market-implied % when ODDS_API_KEY is set.
 */
async function buildLive(
  now: Date,
  cachedPreviousLeagues: Partial<Record<DataSource, Set<number>>>,
): Promise<ScanPayload> {
  let primary: ScanPayload | null = null;

  if (process.env.API_FOOTBALL_KEY) {
    try {
      const payload = await buildPayloadFromApi(
        now,
        cachedPreviousLeagues['api-football'],
      );
      if (payload.rows.length > 0) primary = tagPayloadSource(payload);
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
    const payload = await buildPayloadFromFootballData(
      now,
      cachedPreviousLeagues['football-data'],
    );
    if (payload.rows.length > 0) primary = tagPayloadSource(payload);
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
      const fdcouk = await buildPayloadFromFootballDataCoUk(
        now,
        fdcoukTargets,
        cachedPreviousLeagues['football-data-couk'],
      );
      if (fdcouk.rows.length > 0) {
        if (!primary) primary = tagPayloadSource(fdcouk);
        else {
          const taggedPrimary = tagPayloadSource(primary);
          const taggedFdcouk = tagPayloadSource(fdcouk);
          primary = {
            ...taggedPrimary,
            rows: [...taggedPrimary.rows, ...taggedFdcouk.rows],
            matches: [
              ...(taggedPrimary.matches ?? []),
              ...(taggedFdcouk.matches ?? []),
            ],
            upcomingMatches: [
              ...(taggedPrimary.upcomingMatches ?? []),
              ...(taggedFdcouk.upcomingMatches ?? []),
            ],
          };
        }
      }
    } catch (err) {
      console.error('[data] football-data.co.uk failed', err);
    }
  }

  // TheSportsDB is always available (defaults to the public "123" key). Use it
  // to fill leagues the primary source didn't cover, and also supplement UEFA
  // qualification rows when a primary source only returned main-stage rows.
  const primaryRows = primary?.rows ?? [];
  const coveredLeagues = new Set(primaryRows.map((r) => r.leagueId));
  const missingLeagues = LEAGUE_IDS.filter((id) => !coveredLeagues.has(id));
  const missingUefaQualification = UEFA_LEAGUE_IDS.filter(
    (id) =>
      !primaryRows.some(
        (row) => row.leagueId === id && rowPhase(row) === 'qualification',
      ),
  );
  const backupLeagueIds = [...new Set([...missingLeagues, ...missingUefaQualification])];

  if (backupLeagueIds.length > 0) {
    try {
      const backup = await buildPayloadFromTheSportsDb(
        now,
        backupLeagueIds,
        cachedPreviousLeagues.thesportsdb,
      );
      if (backup.rows.length > 0) {
        if (!primary) return tagPayloadSource(backup);
        const taggedPrimary = tagPayloadSource(primary);
        const taggedBackup = tagPayloadSource(backup);
        console.warn(
          `[data] TheSportsDB filled ${backup.rows.length} rows for ${backupLeagueIds.length} missing league/phase target(s)`,
        );
        const backupRows = taggedBackup.rows.filter((row) => {
          // If the primary source already covers a UEFA league, retain only
          // TheSportsDB's qualification rows; main-stage rows stay primary.
          if (!isUefaLeague(row.leagueId)) return true;
          if (!coveredLeagues.has(row.leagueId)) return true;
          return rowPhase(row) === 'qualification';
        });
        return {
          ...taggedPrimary,
          rows: [...taggedPrimary.rows, ...backupRows],
          matches: [
            ...(taggedPrimary.matches ?? []),
            ...(taggedBackup.matches ?? []),
          ],
          upcomingMatches: [
            ...(taggedPrimary.upcomingMatches ?? []),
            ...(taggedBackup.upcomingMatches ?? []),
          ],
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

  const normalized = await readNormalizedMatchCache();
  if (normalized?.payload) return normalized.payload;
  return buildMockPayload(currentSeason());
}

/** Full refresh used by the daily cron. Falls back to mock if the live build fails. */
export async function refreshPayload(now = new Date()): Promise<ScanPayload> {
  let payload: ScanPayload;
  const cached = await readNormalizedMatchCache();
  const previousSeason = currentSeason(now) - 1;
  const cachedPreviousLeagues: Partial<Record<DataSource, Set<number>>> = {};
  for (const source of [
    'api-football',
    'football-data',
    'football-data-couk',
    'thesportsdb',
  ] as const) {
    cachedPreviousLeagues[source] = new Set(
      (cached?.matches ?? [])
        .filter(
          (match) =>
            match.source === source &&
            match.season === previousSeason &&
            match.status === 'finished',
        )
        .map((match) => match.leagueId),
    );
  }
  try {
    payload = await buildLive(now, cachedPreviousLeagues);
  } catch (err) {
    console.error('[data] refresh live build failed, using mock', err);
    payload = buildMockPayload(currentSeason(now));
  }
  const normalized = mergeNormalizedMatchCache(
    await readNormalizedMatchCache(),
    payload,
    now,
  );
  const mergedPayload = normalized.payload ?? payload;
  await Promise.all([
    writeNormalizedMatchCache(normalized),
    writePayload(mergedPayload),
  ]);
  return mergedPayload;
}
