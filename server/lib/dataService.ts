import {
  mergeNormalizedMatchCache,
  readNormalizedMatchCache,
  readPayload,
  readProviderFlag,
  resetPayloadRefreshStatus,
  writeNormalizedMatchCache,
  writePayload,
  writeProviderFlag,
} from './cache.js';
import { buildPayloadFromApi, PlanRestrictedError } from './apiFootball.js';
import {
  buildPayloadFromFootballData,
  FOOTBALL_DATA_SUPPORTED_LEAGUE_IDS,
} from './footballData.js';
import {
  buildPayloadFromFootballDataCoUk,
  FDCOUK_SUPPORTED_LEAGUE_IDS,
} from './footballDataCoUk.js';
import {
  buildPayloadFromTheSportsDb,
  TSDB_SUPPORTED_LEAGUE_IDS,
} from './theSportsDb.js';
import { ProviderRateLimitError } from './rateLimit.js';
import {
  currentSeason,
  filterLeagueIds,
  leagueById,
  LEAGUE_IDS,
  parseSkippedLeagueIds,
} from '../../shared/leagues.js';
import type { DataSource, ScanPayload, TeamStatRow } from '../../shared/types.js';

type RefreshStatus = NonNullable<ScanPayload['refreshStatus']>;

/** The refresh "day" used for daily completion tracking (Asia/Bangkok). */
export function refreshStatusDate(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
}

/** Today's refresh status from a cached payload, or undefined if stale/missing. */
export function todaysRefreshStatus(
  payload: ScanPayload | null | undefined,
  now: Date = new Date(),
): RefreshStatus | undefined {
  const status = payload?.refreshStatus;
  return status?.date === refreshStatusDate(now) ? status : undefined;
}

/**
 * Records the outcome of refreshing specific leagues in today's status
 * without discarding the other leagues' state. Used by single-league
 * refreshes so the daily refresh does not call providers again for them.
 */
export function recordLeagueRefresh(
  previous: RefreshStatus | undefined,
  leagueIds: readonly number[],
  incompleteLeagueIds: readonly number[],
  now: Date = new Date(),
): RefreshStatus {
  const incomplete = new Set(incompleteLeagueIds);
  const completed = new Set(previous?.completedLeagueIds ?? []);
  const failed = new Set(previous?.failedLeagueIds ?? []);
  for (const id of leagueIds) {
    if (incomplete.has(id)) {
      completed.delete(id);
      failed.add(id);
    } else {
      completed.add(id);
      failed.delete(id);
    }
  }
  const completedLeagueIds = [...completed];
  return {
    date: refreshStatusDate(now),
    attemptedLeagueIds: [
      ...new Set([...(previous?.attemptedLeagueIds ?? []), ...leagueIds]),
    ],
    completedLeagueIds,
    failedLeagueIds: [...failed],
    unavailableLeagueIds: previous?.unavailableLeagueIds ?? [],
    complete: LEAGUE_IDS.every((id) => completed.has(id)),
    skipped: false,
  };
}

function tagPayloadSource(payload: ScanPayload): ScanPayload {
  return {
    ...payload,
    rows: payload.rows.map((row) => ({ ...row, dataSource: payload.source })),
  };
}

function normalizeLeagueName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\bqualification\b/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function leagueIdentityKeys(leagueId: number, leagueName?: string): Set<string> {
  const keys = new Set<string>([`id:${leagueId}`]);
  const configured = leagueById(leagueId);
  if (configured) {
    keys.add(`name:${normalizeLeagueName(configured.name)}`);
    keys.add(`country:${normalizeLeagueName(configured.country)}:${normalizeLeagueName(configured.name)}`);
  }
  if (leagueName) keys.add(`name:${normalizeLeagueName(leagueName)}`);
  return keys;
}

function payloadLeagueKeys(
  payload: ScanPayload | null,
  leagueId: number,
): Set<string> {
  const keys = leagueIdentityKeys(leagueId, leagueById(leagueId)?.name);
  const configuredName = leagueById(leagueId)?.name;
  for (const row of payload?.rows ?? []) {
    if (
      row.leagueId === leagueId ||
      (configuredName !== undefined &&
        normalizeLeagueName(row.leagueName) === normalizeLeagueName(configuredName))
    ) {
      for (const key of leagueIdentityKeys(row.leagueId, row.leagueName)) {
        keys.add(key);
      }
    }
  }
  return keys;
}

function hasFreshLeagueData(
  payload: ScanPayload | null,
  leagueId: number,
  season: number,
): boolean {
  if (!payload) return false;
  const identityKeys = payloadLeagueKeys(payload, leagueId);
  const sameLeague = (candidateId: number, candidateName?: string) =>
    [...leagueIdentityKeys(candidateId, candidateName)].some((key) =>
      identityKeys.has(key),
    );

  // A row is created only when a provider found an upcoming fixture for the
  // league. Use it as the authoritative upcoming-data signal, rather than
  // relying on the optional normalized upcoming list.
  const hasUpcoming = payload.rows.some(
    (row) =>
      sameLeague(row.leagueId, row.leagueName) &&
      row.nextFixture !== undefined,
  );
  const hasHistory =
    (payload.matches ?? []).some(
      (match) =>
        sameLeague(match.leagueId) &&
        match.season === season &&
        match.status === 'finished',
    ) ||
    payload.rows.some(
      (row) =>
        sameLeague(row.leagueId, row.leagueName) &&
        (row.matchLog ?? []).some((match) => match.season === season),
    );
  return hasUpcoming && hasHistory;
}

function hasCompletedLeagueFetch(
  payload: ScanPayload | null,
  leagueId: number,
  season: number,
): boolean {
  if (!payload || payload.incompleteLeagueIds?.includes(leagueId)) return false;
  return (
    payload.fetchedLeagueIds?.includes(leagueId) === true ||
    hasFreshLeagueData(payload, leagueId, season)
  );
}

function uncoveredLeagueIds(
  payload: ScanPayload | null,
  leagueIds: readonly number[],
  season: number,
): number[] {
  return leagueIds.filter(
    (id) => !hasCompletedLeagueFetch(payload, id, season),
  );
}

function mergePayloads(
  higherPriority: ScanPayload,
  fallback: ScanPayload,
): ScanPayload {
  const freshHigherPriorityKeys = new Set<string>();
  for (const leagueId of LEAGUE_IDS) {
    if (!hasFreshLeagueData(higherPriority, leagueId, higherPriority.season)) {
      continue;
    }
    for (const key of payloadLeagueKeys(higherPriority, leagueId)) {
      freshHigherPriorityKeys.add(key);
    }
  }
  const fallbackRows = fallback.rows.filter(
    (row) =>
      ![...leagueIdentityKeys(row.leagueId, row.leagueName)].some((key) =>
        freshHigherPriorityKeys.has(key),
      ),
  );
  const fallbackMatches = (fallback.matches ?? []).filter(
    (match) =>
      ![...leagueIdentityKeys(match.leagueId)].some((key) =>
        freshHigherPriorityKeys.has(key),
      ),
  );
  const fallbackUpcomingMatches = (fallback.upcomingMatches ?? []).filter(
    (match) =>
      ![...leagueIdentityKeys(match.leagueId)].some((key) =>
        freshHigherPriorityKeys.has(key),
      ),
  );
  return {
    ...higherPriority,
    incompleteLeagueIds: [
      ...new Set([
        ...(higherPriority.incompleteLeagueIds ?? []),
        ...(fallback.incompleteLeagueIds ?? []),
      ]),
    ],
    fetchedLeagueIds: [
      ...new Set([
        ...(higherPriority.fetchedLeagueIds ?? []),
        ...(fallback.fetchedLeagueIds ?? []),
      ]),
    ],
    rows: [...higherPriority.rows, ...fallbackRows],
    matches: dedupeMatches([
      ...fallbackMatches,
      ...(higherPriority.matches ?? []),
    ]),
    upcomingMatches: dedupeMatches([
      ...fallbackUpcomingMatches,
      ...(higherPriority.upcomingMatches ?? []),
    ]),
  };
}

/**
 * Builds a fresh payload from the best available live source:
 * 1. API-Football (all 32 leagues/competitions) if API_FOOTBALL_KEY is set — but its FREE
 *    plan only allows seasons 2022–2024, so the current season yields a
 *    PlanRestrictedError; we then fall through to:
 * 2. football-data.org (major EU leagues including the Championship, current
 *    season on the free tier) if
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
  leagueIds?: readonly number[],
): Promise<ScanPayload> {
  let primary: ScanPayload | null = null;

  const skipped = parseSkippedLeagueIds();
  const targetLeagueIds = filterLeagueIds(leagueIds ?? LEAGUE_IDS);
  if (skipped.size > 0) {
    console.info(
      `[data] skipping configured leagues: ${[...skipped].map((id) => leagueById(id)?.name ?? id).join(', ')}`,
    );
  }

  // A plan restriction is a property of the API plan + season, not of the
  // moment, so remember it for a few hours instead of spending a request on
  // every refresh just to receive the same rejection. The flag expires, so a
  // plan upgrade is picked up automatically within that window.
  const apiFootballPlanFlag = `api-football-plan-restricted:${currentSeason(now)}`;
  const apiFootballPlanRestricted =
    Boolean(process.env.API_FOOTBALL_KEY) && (await readProviderFlag(apiFootballPlanFlag));
  if (apiFootballPlanRestricted) {
    console.info(
      '[data] API-Football plan restriction remembered from a recent refresh; using fallbacks',
    );
  }

  if (process.env.API_FOOTBALL_KEY && !apiFootballPlanRestricted) {
    try {
      const payload = await buildPayloadFromApi(
        now,
        cachedPreviousLeagues['api-football'],
        targetLeagueIds,
      );
      if (payload.rows.length > 0) primary = tagPayloadSource(payload);
      else console.warn('[data] API-Football returned 0 rows; trying fallbacks');
    } catch (err) {
      if (err instanceof ProviderRateLimitError) {
        console.warn(
          `[data] ${err.message}; skipping API-Football for this refresh and continuing with fallback providers`,
        );
      } else if (err instanceof PlanRestrictedError) {
        console.warn(
          `[data] API-Football plan restricted (${err.message}); trying fallbacks`,
        );
        await writeProviderFlag(apiFootballPlanFlag, 6 * 60 * 60);
      } else {
        throw err;
      }
    }
  }

  if (process.env.FOOTBALL_DATA_KEY) {
    const footballDataTargets = uncoveredLeagueIds(
      primary,
      FOOTBALL_DATA_SUPPORTED_LEAGUE_IDS.filter((id) => targetLeagueIds.includes(id)),
      currentSeason(now),
    );

    if (footballDataTargets.length > 0) {
      console.info(
        `[data] football-data targets: ${footballDataTargets.join(', ')}`,
      );
      let payload: ScanPayload | null = null;
      try {
        payload = await buildPayloadFromFootballData(
          now,
          footballDataTargets,
          cachedPreviousLeagues['football-data'],
        );
      } catch (err) {
        if (err instanceof ProviderRateLimitError) {
          console.warn(
            `[data] ${err.message}; skipping football-data for targeted leagues and continuing with fallback providers`,
          );
        } else {
          throw err;
        }
      }
      if (payload && payload.rows.length > 0) {
        const taggedPayload = tagPayloadSource(payload);
        primary = primary
          ? mergePayloads(primary, taggedPayload)
          : taggedPayload;
        console.info(
          `[data] football-data supplied ${payload.rows.length} rows for ${footballDataTargets.length} targeted league(s)`,
        );
      } else if (payload) {
        console.warn('[data] football-data returned 0 rows; trying TheSportsDB');
      }
    }
  }

  // football-data.co.uk (free, no key): real half-time goals for Scotland +
  // Turkey, which TheSportsDB can't supply — so their 1st-half metrics aren't
  // blank. Only fill these leagues if a higher-priority source didn't already.
  const fdcoukTargets = uncoveredLeagueIds(
    primary,
    FDCOUK_SUPPORTED_LEAGUE_IDS.filter((id) => targetLeagueIds.includes(id)),
    currentSeason(now),
  );
  if (fdcoukTargets.length > 0) {
    console.info(
      `[data] football-data.co.uk targets: ${fdcoukTargets.join(', ')}`,
    );
    try {
      const fdcouk = await buildPayloadFromFootballDataCoUk(
        now,
        fdcoukTargets,
        cachedPreviousLeagues['football-data-couk'],
      );
      if (fdcouk.rows.length > 0) {
        if (!primary) primary = tagPayloadSource(fdcouk);
        else {
          const taggedFdcouk = tagPayloadSource(fdcouk);
          primary = mergePayloads(primary, taggedFdcouk);
        }
      }
    } catch (err) {
      console.error('[data] football-data.co.uk failed', err);
    }
  }

  // TheSportsDB is always available (defaults to the public "123" key), but
  // only fetch leagues whose higher-priority data is missing either current
  // season history or an upcoming fixture.
  const coveredLeagues = new Set(
    targetLeagueIds.filter((id) =>
      hasCompletedLeagueFetch(primary, id, currentSeason(now)),
    ),
  );
  const missingLeagues = targetLeagueIds.filter((id) => !coveredLeagues.has(id));
  console.info(
    missingLeagues.length > 0
      ? `[data] TheSportsDB targets: ${missingLeagues.join(', ')}`
      : '[data] TheSportsDB targets: none',
  );

  if (missingLeagues.length > 0) {
    const unsupportedByTheSportsDb = missingLeagues.filter(
      (id) => !TSDB_SUPPORTED_LEAGUE_IDS.includes(id),
    );
    if (unsupportedByTheSportsDb.length > 0) {
      console.warn(
        `[data] no fallback provider supports: ${unsupportedByTheSportsDb
          .map((id) => leagueById(id)?.name ?? id)
          .join(', ')}`,
      );
    }
    try {
      const backup = await buildPayloadFromTheSportsDb(
        now,
        missingLeagues,
        cachedPreviousLeagues.thesportsdb,
      );
      if (
        backup.rows.length > 0 ||
        (backup.fetchedLeagueIds?.length ?? 0) > 0 ||
        (backup.incompleteLeagueIds?.length ?? 0) > 0
      ) {
        if (!primary) {
          return tagPayloadSource(backup);
        } else {
          const taggedBackup = tagPayloadSource(backup);
          if (backup.rows.length > 0) {
            console.warn(
              `[data] TheSportsDB filled ${backup.rows.length} rows for ${missingLeagues.length} missing league(s)`,
            );
          }
          return mergePayloads(primary, taggedBackup);
        }
      }
    } catch (err) {
      console.error('[data] TheSportsDB backup failed', err);
    }
  } else {
    console.info(
      '[data] TheSportsDB skipped: higher-priority providers have fresh upcoming and history data for all leagues',
    );
  }

  if (primary) return primary;
  throw new Error('No real provider returned usable data');
}

function isRealPayload(payload: ScanPayload | null): payload is ScanPayload {
  return Boolean(
    payload &&
      payload.source !== 'mock' &&
      payload.rows.length > 0 &&
      payload.rows.every(
        (row) =>
          row.dataSource === 'api-football' ||
          row.dataSource === 'football-data' ||
          row.dataSource === 'football-data-couk' ||
          row.dataSource === 'thesportsdb',
      ),
  );
}

type PayloadMatch = NonNullable<ScanPayload['matches']>[number];

const DUPLICATE_MATCH_WINDOW_MS = 36 * 60 * 60 * 1000;

function normalizedName(name: string | undefined | null): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * Collapses the same fixture stored under different keys (provider event id
 * changes, stale cache entries, timezone-shifted dates). Two teams never meet
 * twice in one league within ~1.5 days. Later entries win ties, so callers
 * should list higher-priority matches last.
 */
function dedupeMatches<T extends PayloadMatch>(list: T[]): T[] {
  const teamKey = (id: unknown, name: string | undefined) =>
    normalizedName(name) || String(id ?? '');
  const quality = (m: T) =>
    (m.homeGoals != null && m.awayGoals != null ? 2 : 0) +
    (m.homeHalfTimeGoals != null && m.awayHalfTimeGoals != null ? 1 : 0);
  const groups = new Map<string, { m: T; i: number }[]>();
  list.forEach((m, i) => {
    const a = teamKey(m.homeTeamId, m.homeTeam);
    const b = teamKey(m.awayTeamId, m.awayTeam);
    const key = `${m.leagueId}|${m.status}|${a < b ? `${a}|${b}` : `${b}|${a}`}`;
    const g = groups.get(key);
    if (g) g.push({ m, i });
    else groups.set(key, [{ m, i }]);
  });
  const drop = new Set<number>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((x, y) => Date.parse(x.m.date) - Date.parse(y.m.date));
    let cluster: { m: T; i: number }[] = [];
    const flush = () => {
      if (cluster.length > 1) {
        const best = cluster.reduce((acc, c) =>
          quality(c.m) > quality(acc.m) ||
          (quality(c.m) === quality(acc.m) && c.i > acc.i)
            ? c
            : acc,
        );
        for (const c of cluster) if (c !== best) drop.add(c.i);
      }
      cluster = [];
    };
    for (const c of g) {
      const last = cluster[cluster.length - 1];
      if (
        last &&
        !(Math.abs(Date.parse(c.m.date) - Date.parse(last.m.date)) <= DUPLICATE_MATCH_WINDOW_MS)
      ) {
        flush();
      }
      cluster.push(c);
    }
    flush();
  }
  return drop.size ? list.filter((_, i) => !drop.has(i)) : list;
}

function combineCachedPayloads(
  primary: ScanPayload | null,
  secondary: ScanPayload | null,
): ScanPayload | null {
  const payload = primary ?? secondary;
  if (!payload) return null;
  const rows = new Map<string, TeamStatRow>();
  for (const row of [...(secondary?.rows ?? []), ...(primary?.rows ?? [])]) {
    rows.set(
      `${row.dataSource ?? 'unknown'}|${row.leagueId}|${row.teamId}`,
      row,
    );
  }
  const matches = new Map<string, NonNullable<ScanPayload['matches']>[number]>();
  for (const match of [
    ...(secondary?.matches ?? []),
    ...(primary?.matches ?? []),
  ]) {
    matches.set(match.key, match);
  }
  const upcomingMatches = new Map<
    string,
    NonNullable<ScanPayload['upcomingMatches']>[number]
  >();
  for (const match of [
    ...(secondary?.upcomingMatches ?? []),
    ...(primary?.upcomingMatches ?? []),
  ]) {
    upcomingMatches.set(match.key, match);
  }
  return {
    ...secondary,
    ...primary,
    ...payload,
    rows: [...rows.values()],
    matches: dedupeMatches([...matches.values()]),
    upcomingMatches: dedupeMatches([...upcomingMatches.values()]),
  };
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
  const normalized = await readNormalizedMatchCache();
  const combined = combineCachedPayloads(cached, normalized?.payload ?? null);
  if (isRealPayload(combined)) return combined;
  throw new Error('No real cached provider data is available');
}

/** Clears today's completion state without deleting cached match data. */
export async function resetDailyRefreshStatus(
  now = new Date(),
): Promise<ScanPayload> {
  const date = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
  return resetPayloadRefreshStatus(date);
}

/** Full refresh used by the daily cron. Never stores mock data. */
export async function refreshPayload(now = new Date()): Promise<ScanPayload> {
  const cached = await readNormalizedMatchCache();
  const cachedPayload = (await readPayload()) ?? cached?.payload ?? null;
  const normalizedPayload = cached?.payload;
  const preservedPayload = cachedPayload
    ? {
        ...cachedPayload,
        rows: [
          ...(normalizedPayload?.rows ?? []),
          ...cachedPayload.rows,
        ],
        matches: [
          ...(normalizedPayload?.matches ?? []),
          ...(cachedPayload.matches ?? []),
        ],
        upcomingMatches: [
          ...(normalizedPayload?.upcomingMatches ?? []),
          ...(cachedPayload.upcomingMatches ?? []),
        ],
      }
    : normalizedPayload;
  const existingNormalized = preservedPayload
    ? {
        version: 1 as const,
        currentSeason: preservedPayload.season,
        previousSeason: preservedPayload.season - 1,
        generatedAt: preservedPayload.generatedAt,
        matches: [
          ...(cached?.matches ?? []),
          ...(preservedPayload.matches ?? []),
        ],
        upcoming: [
          ...(cached?.upcoming ?? []),
          ...(preservedPayload.upcomingMatches ?? []),
        ],
        payload: preservedPayload,
      }
    : cached;
  const date = refreshStatusDate(now);
  // refreshStatus is persisted with the payload. It is valid only for the
  // current Bangkok calendar date; tomorrow starts a fresh attempt for every
  // configured league, including leagues that failed today.
  const previousStatus =
    cachedPayload?.refreshStatus?.date === date ? cachedPayload.refreshStatus : undefined;
  // The daily status is authoritative. A successful provider fetch can
  // legitimately produce no display rows (for example, no upcoming fixture),
  // but it must still prevent duplicate same-day provider requests.
  const completedBefore = new Set(previousStatus?.completedLeagueIds ?? []);
  for (const leagueId of completedBefore) {
    console.info(
      `[data] league ${leagueById(leagueId)?.name ?? leagueId} already completed fetching for today; skipping provider requests`,
    );
  }
  const targetLeagueIds = LEAGUE_IDS.filter((id) => !completedBefore.has(id));
  if (targetLeagueIds.length === 0 && cachedPayload) {
    const mergedCachedPayload =
      combineCachedPayloads(cachedPayload, normalizedPayload ?? null) ??
      cachedPayload;
    const completePayload = {
      ...mergedCachedPayload,
      refreshStatus: {
        ...previousStatus!,
        skipped: true,
      },
    };
    await writePayload(completePayload);
    return completePayload;
  }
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
  let payload: ScanPayload;
  try {
    payload = await buildLive(now, cachedPreviousLeagues, targetLeagueIds);
  } catch (err) {
    if (
      !(err instanceof Error) ||
      err.message !== 'No real provider returned usable data' ||
      !isRealPayload(cachedPayload)
    ) {
      throw err;
    }

    // Keep serving the last real snapshot when every targeted provider is
    // unavailable, while leaving today's refresh explicitly incomplete so the
    // failed leagues are retried on the next run.
    const unavailableLeagueIds = targetLeagueIds.filter(
      (id) =>
        !FOOTBALL_DATA_SUPPORTED_LEAGUE_IDS.includes(id) &&
        !TSDB_SUPPORTED_LEAGUE_IDS.includes(id),
    );
    const failedLeagueIds = targetLeagueIds.filter(
      (id) => !unavailableLeagueIds.includes(id),
    );
    const fallbackCompletedLeagueIds = [
      ...new Set([...completedBefore, ...unavailableLeagueIds]),
    ];
    const fallbackPayload: ScanPayload = {
      ...cachedPayload,
      incompleteLeagueIds: failedLeagueIds,
      refreshStatus: {
        date,
        attemptedLeagueIds: targetLeagueIds,
        completedLeagueIds: fallbackCompletedLeagueIds,
        failedLeagueIds,
        unavailableLeagueIds,
        complete: LEAGUE_IDS.every((id) =>
          fallbackCompletedLeagueIds.includes(id),
        ),
        skipped: false,
      },
    };
    console.warn(
      '[data] no provider returned usable data; preserving the last real cached payload',
    );
    await writePayload(fallbackPayload);
    return fallbackPayload;
  }
  const incompleteThisRun = new Set(payload.incompleteLeagueIds ?? []);
  const completedThisRun = targetLeagueIds.filter(
    (id) =>
      !incompleteThisRun.has(id) &&
      (hasFreshLeagueData(payload, id, currentSeason(now)) ||
        payload.fetchedLeagueIds?.includes(id)),
  );
  const unavailableThisRun = targetLeagueIds.filter(
    (id) =>
      !incompleteThisRun.has(id) &&
      !completedThisRun.includes(id),
  );
  const unavailableBefore = previousStatus?.unavailableLeagueIds ?? [];
  const unavailableLeagueIds = [
    ...new Set([...unavailableBefore, ...unavailableThisRun]),
  ];
  const completedLeagueIds = [
    ...new Set([
      ...completedBefore,
      ...completedThisRun,
      ...unavailableLeagueIds,
    ]),
  ];
  const failedLeagueIds = targetLeagueIds.filter((id) =>
    incompleteThisRun.has(id),
  );
  const refreshStatus = {
    date,
    attemptedLeagueIds: targetLeagueIds,
    completedLeagueIds,
    failedLeagueIds,
    unavailableLeagueIds,
    complete: LEAGUE_IDS.every((id) => completedLeagueIds.includes(id)),
    skipped: false,
  };
  const normalized = mergeNormalizedMatchCache(
    existingNormalized,
    payload,
    now,
  );
  const mergedPayload = {
    ...(normalized.payload ?? payload),
    refreshStatus,
  };
  await Promise.all([
    writeNormalizedMatchCache(normalized),
    writePayload(mergedPayload),
  ]);
  return mergedPayload;
}
