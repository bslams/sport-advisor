import { Redis } from '@upstash/redis';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import {
  METRIC_KEYS,
  type MatchResult,
  type MetricKey,
  type MetricStat,
  type NormalizedMatch,
  type ScanPayload,
  type TeamStatRow,
  type DataSource,
} from '../../shared/types.js';
import { aggregateMetric, outcomeFor } from '../../shared/stats.js';
import { leagueSeasonInfo } from '../../shared/leagues.js';

const CACHE_KEY = 'sport-advisor:scan-payload';
const CACHE_VERSION_KEY = 'sport-advisor:cache-version';
const TSDB_EVENTS_CACHE_KEY = 'sport-advisor:tsdb-events-cache';
const MATCH_CACHE_KEY = 'sport-advisor:normalized-match-cache';
const MATCH_CACHE_VERSION_KEY = 'sport-advisor:normalized-match-cache-version';
const COMPRESSED_PAYLOAD_PREFIX = 'gzip:';
const LONG_TERM_CACHE_TTL_SECONDS = 60 * 60 * 24 * 365 * 10;
const CACHE_SCHEMA_VERSION = 3;
// Keep the normalized cache compatible with the existing Redis entries. The
// normalized structure remains backward-compatible with schema version 3.
const MATCH_CACHE_SCHEMA_VERSION = CACHE_SCHEMA_VERSION;

// In-memory fallback so the app works locally without Upstash configured.
let memoryCache: ScanPayload | null = null;

// When Upstash isn't configured (typical local dev), persist to a file so the
// cache is SHARED across processes (e.g. `npm run fetch:latest` writing it and
// the `dev:api` server reading it) and survives `tsx watch` restarts. Without
// this the in-memory cache would be per-process, so a refresh in one process
// would never be visible to the server serving /api/scan → stale mock data.
const FILE_CACHE_PATH =
  process.env.LOCAL_CACHE_FILE || join(process.cwd(), '.cache', 'sport-advisor-cache.json');
const TSDB_EVENTS_FILE_CACHE_PATH =
  process.env.LOCAL_TSDB_EVENTS_CACHE_FILE ||
  join(process.cwd(), '.cache', 'sport-advisor-tsdb-events-cache.json');
const MATCH_FILE_CACHE_PATH =
  process.env.LOCAL_MATCH_CACHE_FILE ||
  join(process.cwd(), '.cache', 'sport-advisor-normalized-match-cache.json');

function readFileCache(): ScanPayload | null {
  try {
    if (!existsSync(FILE_CACHE_PATH)) return null;
    return JSON.parse(readFileSync(FILE_CACHE_PATH, 'utf8')) as ScanPayload;
  } catch (err) {
    console.error('[cache] file read failed', err);
    return null;
  }
}

function writeFileCache(payload: ScanPayload): void {
  try {
    const dir = dirname(FILE_CACHE_PATH);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(FILE_CACHE_PATH, JSON.stringify(payload), 'utf8');
  } catch (err) {
    console.error('[cache] file write failed (kept in memory)', err);
  }
}

/**
 * Raw TheSportsDB events cache, keyed per league — kept SEPARATE from the
 * scan payload cache above. TheSportsDB's shared free "123" key is heavily
 * rate-limited (HTTP 429, and Cloudflare 1015 blocks under load — shared
 * globally with every other user of that public test key, not just us), and
 * a full round-by-round season backfill for busy leagues can be dozens of
 * requests. Persisting the raw events we've already fetched means each
 * subsequent daily refresh only needs to fetch the couple of NEW rounds
 * since last time, instead of re-fetching the entire season from scratch —
 * cutting daily request volume by >90% and making refreshes resilient to
 * the key's rate limit. Prior-season events used only for head-to-head
 * history are cached separately from the current-season event list.
 */
export interface TsdbLeagueEventsCache {
  seasonStr: string;
  /** Internal competition-season boundary, distinct from the provider season parameter. */
  seasonKey?: string;
  lastRoundFetched: number;
  /**
   * Rounds already fetched via eventsround whose matches are all settled
   * (finished / postponed / cancelled), or confirmed empty. Never re-requested.
   */
  completedRounds?: number[];
  /** Force-history flags: rounds already force-updated (flag 'Y'); others are 'N'. */
  forcedRounds?: number[];
  /** True when every history round up to the upcoming round has flag 'Y'. */
  forceComplete?: boolean;
  /** Season/tournament key the force flags belong to (flags reset on change). */
  forceSeasonKey?: string;
  events: unknown[];
  h2hSeasonStr?: string;
  h2hLastRoundFetched?: number;
  h2hComplete?: boolean;
  h2hEvents?: unknown[];
}
type TsdbEventsCacheFile = Record<string, TsdbLeagueEventsCache>;

export interface NormalizedMatchCache {
  version: 1;
  currentSeason: number;
  previousSeason: number;
  generatedAt: string;
  matches: NormalizedMatch[];
  upcoming: NormalizedMatch[];
  payload?: ScanPayload;
}

let tsdbEventsMemoryCache: TsdbEventsCacheFile | null = null;

function parseTsdbEventsCache(
  cached: TsdbEventsCacheFile | string,
): TsdbEventsCacheFile {
  if (typeof cached !== 'string') return cached;
  if (cached.startsWith(COMPRESSED_PAYLOAD_PREFIX)) {
    return JSON.parse(
      gunzipSync(
        Buffer.from(cached.slice(COMPRESSED_PAYLOAD_PREFIX.length), 'base64'),
      ).toString('utf8'),
    ) as TsdbEventsCacheFile;
  }
  return JSON.parse(cached) as TsdbEventsCacheFile;
}

function readTsdbEventsFileCache(): TsdbEventsCacheFile | null {
  try {
    if (!existsSync(TSDB_EVENTS_FILE_CACHE_PATH)) return null;
    return JSON.parse(readFileSync(TSDB_EVENTS_FILE_CACHE_PATH, 'utf8')) as TsdbEventsCacheFile;
  } catch (err) {
    console.error('[cache] tsdb events file read failed', err);
    return null;
  }
}

function writeTsdbEventsFileCache(data: TsdbEventsCacheFile): void {
  try {
    const dir = dirname(TSDB_EVENTS_FILE_CACHE_PATH);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(TSDB_EVENTS_FILE_CACHE_PATH, JSON.stringify(data), 'utf8');
  } catch (err) {
    console.error('[cache] tsdb events file write failed (kept in memory)', err);
  }
}

// Redis stores each league's events under its own key, so a read or write
// moves only that league instead of the whole all-leagues blob. The legacy
// combined key (TSDB_EVENTS_CACHE_KEY) is still read as a fallback for leagues
// not yet migrated; it is never written again.
const TSDB_LEAGUE_EVENTS_KEY_PREFIX = 'sport-advisor:tsdb-events:';

function tsdbLeagueEventsKey(tsdbLeagueId: string): string {
  return `${TSDB_LEAGUE_EVENTS_KEY_PREFIX}${tsdbLeagueId}`;
}

function parseTsdbLeagueEventsEntry(
  cached: TsdbLeagueEventsCache | string,
): TsdbLeagueEventsCache {
  if (typeof cached !== 'string') return cached;
  if (cached.startsWith(COMPRESSED_PAYLOAD_PREFIX)) {
    return JSON.parse(
      gunzipSync(
        Buffer.from(cached.slice(COMPRESSED_PAYLOAD_PREFIX.length), 'base64'),
      ).toString('utf8'),
    ) as TsdbLeagueEventsCache;
  }
  return JSON.parse(cached) as TsdbLeagueEventsCache;
}

// TheSportsDB events carry ~50 fields (badges, posters, videos, venue, ...),
// but only these are ever read (the `TsdbEvent` interface in theSportsDb.ts,
// plus our own `eventPagePath`). Redis keeps just these to stay small. Keep
// this list in sync if the code starts reading another event field.
const TSDB_STORED_EVENT_FIELDS = [
  'idEvent',
  'dateEvent',
  'strTimestamp',
  'strStatus',
  'strSeason',
  'intRound',
  'idHomeTeam',
  'idAwayTeam',
  'strHomeTeam',
  'strAwayTeam',
  'intHomeScore',
  'intAwayScore',
  'intHomeScoreHT',
  'intAwayScoreHT',
  'eventPagePath',
] as const;

function trimTsdbEvent(event: unknown): unknown {
  if (!event || typeof event !== 'object') return event;
  const source = event as Record<string, unknown>;
  const trimmed: Record<string, unknown> = {};
  for (const field of TSDB_STORED_EVENT_FIELDS) {
    if (field in source) trimmed[field] = source[field];
  }
  return trimmed;
}

function trimTsdbLeagueEventsEntry(entry: TsdbLeagueEventsCache): TsdbLeagueEventsCache {
  return {
    ...entry,
    events: (entry.events ?? []).map(trimTsdbEvent),
    h2hEvents: entry.h2hEvents?.map(trimTsdbEvent),
  };
}

async function setTsdbLeagueEventsKey(
  redis: Redis,
  tsdbLeagueId: string,
  entry: TsdbLeagueEventsCache,
  options: { onlyIfMissing?: boolean } = {},
): Promise<void> {
  // Keep season-long event history for 10 years, separate from the
  // short-lived daily scan payload.
  const compressed = gzipSync(JSON.stringify(trimTsdbLeagueEventsEntry(entry))).toString('base64');
  const value = `${COMPRESSED_PAYLOAD_PREFIX}${compressed}`;
  const key = tsdbLeagueEventsKey(tsdbLeagueId);
  if (options.onlyIfMissing) {
    await redis.set(key, value, { ex: LONG_TERM_CACHE_TTL_SECONDS, nx: true });
  } else {
    await redis.set(key, value, { ex: LONG_TERM_CACHE_TTL_SECONDS });
  }
}

/**
 * One-time migration of the legacy all-leagues blob: copy every league to its
 * own key (never overwriting a newer per-league key), confirm all copies
 * exist, then delete the legacy key. Returns the legacy data so the current
 * process can answer reads from it. If any step fails the legacy key is kept
 * and the migration retries on a later run.
 */
async function migrateLegacyTsdbEvents(redis: Redis): Promise<TsdbEventsCacheFile | null> {
  const cached = await redis.get<TsdbEventsCacheFile | string>(TSDB_EVENTS_CACHE_KEY);
  if (!cached) return null;
  const legacy = parseTsdbEventsCache(cached);
  const leagueIds = Object.keys(legacy);
  try {
    for (const tsdbLeagueId of leagueIds) {
      await setTsdbLeagueEventsKey(redis, tsdbLeagueId, legacy[tsdbLeagueId], {
        onlyIfMissing: true,
      });
    }
    const copied =
      leagueIds.length === 0 ? 0 : await redis.exists(...leagueIds.map(tsdbLeagueEventsKey));
    if (copied === leagueIds.length) {
      await redis.del(TSDB_EVENTS_CACHE_KEY);
      console.info(
        `[cache] migrated ${leagueIds.length} TheSportsDB leagues to per-league keys; legacy key removed`,
      );
    } else {
      console.warn(
        `[cache] tsdb events migration incomplete (${copied}/${leagueIds.length}); legacy key kept`,
      );
    }
  } catch (err) {
    console.warn('[cache] tsdb events migration failed; legacy key kept', err);
  }
  return legacy;
}

// Run the legacy migration at most once per process.
let legacyTsdbEventsRead: Promise<TsdbEventsCacheFile | null> | null = null;

function readLegacyTsdbEvents(redis: Redis): Promise<TsdbEventsCacheFile | null> {
  legacyTsdbEventsRead ??= migrateLegacyTsdbEvents(redis).catch((err) => {
    legacyTsdbEventsRead = null;
    throw err;
  });
  return legacyTsdbEventsRead;
}

export async function readTsdbLeagueEvents(
  tsdbLeagueId: string,
): Promise<TsdbLeagueEventsCache | null> {
  const redis = getRedis();
  if (!redis) {
    const all = tsdbEventsMemoryCache ?? readTsdbEventsFileCache();
    return all?.[tsdbLeagueId] ?? null;
  }
  try {
    const cached = await redis.get<TsdbLeagueEventsCache | string>(
      tsdbLeagueEventsKey(tsdbLeagueId),
    );
    if (cached) return parseTsdbLeagueEventsEntry(cached);

    // Not migrated yet (or a league with no cache): fall back to the legacy
    // blob, which migrates all leagues once and then removes the blob.
    return (await readLegacyTsdbEvents(redis))?.[tsdbLeagueId] ?? null;
  } catch (err) {
    console.error('[cache] tsdb events redis read failed, using file/memory fallback', err);
    const all = tsdbEventsMemoryCache ?? readTsdbEventsFileCache();
    return all?.[tsdbLeagueId] ?? null;
  }
}

export async function writeTsdbLeagueEvents(
  tsdbLeagueId: string,
  entry: TsdbLeagueEventsCache,
): Promise<void> {
  const redis = getRedis();
  if (!redis) {
    const all = tsdbEventsMemoryCache ?? readTsdbEventsFileCache() ?? {};
    all[tsdbLeagueId] = entry;
    tsdbEventsMemoryCache = all;
    writeTsdbEventsFileCache(all);
    return;
  }

  try {
    // Only this league's key is written; no read of the other leagues needed.
    await setTsdbLeagueEventsKey(redis, tsdbLeagueId, entry);
  } catch (err) {
    console.error('[cache] tsdb events redis write failed (kept in memory)', err);
    const all = tsdbEventsMemoryCache ?? readTsdbEventsFileCache() ?? {};
    all[tsdbLeagueId] = entry;
    tsdbEventsMemoryCache = all;
    writeTsdbEventsFileCache(all);
  }
}


function readMatchFileCache(): NormalizedMatchCache | null {
  try {
    if (!existsSync(MATCH_FILE_CACHE_PATH)) return null;
    return JSON.parse(readFileSync(MATCH_FILE_CACHE_PATH, 'utf8')) as NormalizedMatchCache;
  } catch (err) {
    console.error('[cache] normalized match file read failed', err);
    return null;
  }
}

function writeMatchFileCache(cache: NormalizedMatchCache): void {
  try {
    const dir = dirname(MATCH_FILE_CACHE_PATH);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(MATCH_FILE_CACHE_PATH, JSON.stringify(cache), 'utf8');
  } catch (err) {
    console.error('[cache] normalized match file write failed', err);
  }
}

let matchMemoryCache: NormalizedMatchCache | null = null;

function sanitizeNormalizedMatchCache(cache: NormalizedMatchCache): NormalizedMatchCache {
  const sanitizedPayload = cache.payload
    ? sanitizeScanPayload(cache.payload)
    : undefined;
  const owners = providerOwnersByLeague(sanitizedPayload);
  const matchSourcesByLeague = new Map<number, Set<DataSource>>();
  for (const match of cache.matches ?? []) {
    if (!isRealDataSource(match.source)) continue;
    const sources = matchSourcesByLeague.get(match.leagueId) ?? new Set<DataSource>();
    sources.add(match.source);
    matchSourcesByLeague.set(match.leagueId, sources);
  }
  const ownedMatches = (cache.matches ?? []).filter((match) => {
    const owner = owners.get(match.leagueId);
    return (
      !owner ||
      match.source === owner ||
      !(matchSourcesByLeague.get(match.leagueId)?.has(owner) ?? false)
    );
  });
  const ownedUpcoming = (cache.upcoming ?? []).filter((match) => {
    const owner = owners.get(match.leagueId);
    return (
      !owner ||
      match.source === owner ||
      !(matchSourcesByLeague.get(match.leagueId)?.has(owner) ?? false)
    );
  });
  const compacted = {
    ...cache,
    matches: dedupeMatches(
      ownedMatches.filter((match) => match.source !== 'mock'),
    ),
    upcoming: dedupeMatches(
      ownedUpcoming.filter((match) => match.source !== 'mock'),
    ),
    payload: sanitizedPayload,
  };
  return {
    ...compacted,
    matches: compacted.matches.map(compactNormalizedMatch),
    upcoming: compacted.upcoming.map(compactNormalizedMatch),
  };
}

function compactNormalizedMatch(match: NormalizedMatch): NormalizedMatch {
  return {
    key: match.key,
    source: match.source,
    providerMatchId: match.providerMatchId,
    leagueId: match.leagueId,
    season: match.season,
    phase: match.phase,
    status: match.status,
    date: match.date,
    homeTeamId: match.homeTeamId,
    awayTeamId: match.awayTeamId,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
    homeGoals: match.homeGoals,
    awayGoals: match.awayGoals,
    homeHalfTimeGoals: match.homeHalfTimeGoals,
    awayHalfTimeGoals: match.awayHalfTimeGoals,
    round: match.round,
    updatedAt: match.updatedAt,
  };
}

function compactNormalizedCache(cache: NormalizedMatchCache): NormalizedMatchCache {
  return {
    ...cache,
    matches: (cache.matches ?? []).map(compactNormalizedMatch),
    upcoming: (cache.upcoming ?? []).map(compactNormalizedMatch),
  };
}

function compactNormalizedMatchCacheForWrite(cache: NormalizedMatchCache): NormalizedMatchCache {
  return {
    ...cache,
    matches: (cache.matches ?? []).map(compactNormalizedMatch),
    upcoming: (cache.upcoming ?? []).map(compactNormalizedMatch),
    payload: cache.payload
      ? compactScanPayloadForRedis({
          ...cache.payload,
          matches: undefined,
          upcomingMatches: undefined,
        })
      : undefined,
  };
}

async function readRedisWithFallback<T>(
  redis: Redis,
  key: string,
  fallback: () => Promise<T | null> | T | null,
): Promise<T | null> {
  try {
    return await redis.get<T>(key);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('Fixed plan limits') || message.includes('rate limit')) {
      console.warn('[cache] Upstash fixed-plan limit hit while reading key:', key);
      return fallback();
    }
    console.warn('[cache] redis read failed for key:', key, err);
    return fallback();
  }
}

async function redisHasCompatibleSchema(redis: Redis, key: string): Promise<boolean> {
  const version = await readRedisWithFallback<number | string | null>(redis, key, () => null);
  if (version === null) return false;
  const expected =
    key === MATCH_CACHE_VERSION_KEY
      ? MATCH_CACHE_SCHEMA_VERSION
      : CACHE_SCHEMA_VERSION;
  return Number(version) === expected;
}

// ---------------------------------------------------------------------------
// Shared payload rows
//
// The scan payload's `rows` (the bulk of both keys, ~2 MB compressed) are the
// same in `scan-payload` and in `normalized-match-cache.payload`. Redis keeps
// one copy: the normalized cache stores the rows plus their hash (also kept
// in a tiny sidecar key), and the scan payload stores only that hash in place
// of `rows` when they match. Readers get exactly the same objects back. If
// the rows differ, the scan payload is stored in full as before. The scan
// payload keeps its own 3-day TTL; the shared rows live in the long-lived
// normalized cache.
// ---------------------------------------------------------------------------
const MATCH_CACHE_ROWS_HASH_KEY = 'sport-advisor:normalized-match-cache-rows-hash';
const NORMALIZED_ROWS_HASH_FIELD = 'payloadRowsHash';
const SCAN_ROWS_REF_FIELD = 'rowsRef';
const SCAN_PAYLOAD_TTL_SECONDS = 60 * 60 * 24 * 3;
/** Lets back-to-back reads (scan payload + normalized cache) share one download. */
const NORMALIZED_READ_MEMO_MS = 10_000;

let normalizedRawMemo: { data: string; at: number } | null = null;
let pendingNormalizedWrite: Promise<void> | null = null;

function hashPayloadRows(rows: unknown): string {
  // Prefixed so the stored value never parses as JSON (Upstash auto-deserializes).
  return `sha256:${createHash('sha256').update(JSON.stringify(rows ?? null)).digest('hex')}`;
}

function encodeCompressed(value: unknown): string {
  return `${COMPRESSED_PAYLOAD_PREFIX}${gzipSync(JSON.stringify(value)).toString('base64')}`;
}

async function readNormalizedRaw(
  redis: Redis,
): Promise<NormalizedMatchCache | string | null> {
  if (normalizedRawMemo && Date.now() - normalizedRawMemo.at < NORMALIZED_READ_MEMO_MS) {
    return normalizedRawMemo.data;
  }
  const data = await readRedisWithFallback<NormalizedMatchCache | string>(
    redis,
    MATCH_CACHE_KEY,
    () => null,
  );
  normalizedRawMemo = typeof data === 'string' ? { data, at: Date.now() } : null;
  return data;
}

/** Decodes the stored normalized cache and splits off the internal rows hash. */
function decodeNormalized(
  data: NormalizedMatchCache | string | null,
): { cache: NormalizedMatchCache; rowsHash: string | undefined } | null {
  if (!data) return null;
  const parsed = (
    typeof data === 'string'
      ? JSON.parse(
          gunzipSync(Buffer.from(data.slice(COMPRESSED_PAYLOAD_PREFIX.length), 'base64')).toString(
            'utf8',
          ),
        )
      : data
  ) as NormalizedMatchCache & { [NORMALIZED_ROWS_HASH_FIELD]?: string };
  const { [NORMALIZED_ROWS_HASH_FIELD]: rowsHash, ...cache } = parsed;
  return { cache: cache as NormalizedMatchCache, rowsHash };
}

async function storeNormalizedMatchCache(
  redis: Redis,
  compacted: NormalizedMatchCache,
): Promise<void> {
  const rowsHash = compacted.payload ? hashPayloadRows(compacted.payload.rows) : null;
  const stored = rowsHash
    ? { ...compacted, [NORMALIZED_ROWS_HASH_FIELD]: rowsHash }
    : compacted;
  normalizedRawMemo = null;
  // The cache and its rows-hash sidecar are written atomically, so a reader
  // never sees a hash that does not belong to the stored rows.
  const tx = redis.multi();
  tx.set(MATCH_CACHE_KEY, encodeCompressed(stored), { ex: LONG_TERM_CACHE_TTL_SECONDS });
  if (rowsHash) {
    tx.set(MATCH_CACHE_ROWS_HASH_KEY, rowsHash, { ex: LONG_TERM_CACHE_TTL_SECONDS });
  } else {
    tx.del(MATCH_CACHE_ROWS_HASH_KEY);
  }
  await tx.exec();
  normalizedRawMemo = null;
}

async function storeScanPayload(redis: Redis, compacted: ScanPayload): Promise<void> {
  // A normalized-cache write started just before (same refresh) decides which
  // rows are shared, so wait for it.
  if (pendingNormalizedWrite) await pendingNormalizedWrite.catch(() => undefined);
  let stored: unknown = compacted;
  try {
    const normalizedRowsHash = await redis.get<string>(MATCH_CACHE_ROWS_HASH_KEY);
    if (
      typeof normalizedRowsHash === 'string' &&
      hashPayloadRows(compacted.rows) === normalizedRowsHash
    ) {
      // Same key order as the full payload, with `rows` swapped for the hash.
      stored = Object.fromEntries(
        Object.entries(compacted).map(([key, value]) =>
          key === 'rows' ? [SCAN_ROWS_REF_FIELD, normalizedRowsHash] : [key, value],
        ),
      );
    }
  } catch (err) {
    console.warn('[cache] rows hash lookup failed; storing full scan payload', err);
  }
  await redis.set(CACHE_KEY, encodeCompressed(stored), { ex: SCAN_PAYLOAD_TTL_SECONDS });
}

/** Reads the stored scan payload, restoring shared rows from the normalized cache. */
async function readStoredScanPayload(redis: Redis): Promise<ScanPayload | null> {
  const decoded = decodeRedisPayload(await redis.get<ScanPayload | string>(CACHE_KEY)) as
    | (ScanPayload & { [SCAN_ROWS_REF_FIELD]?: string })
    | null;
  if (!decoded) return null;
  const rowsRef = decoded[SCAN_ROWS_REF_FIELD];
  if (typeof rowsRef !== 'string') return decoded;
  const normalized = decodeNormalized(await readNormalizedRaw(redis));
  if (!normalized?.cache.payload || normalized.rowsHash !== rowsRef) {
    // Only possible if another process rewrote the rows in between; treat
    // the scan payload as missing (callers already handle that case).
    console.warn('[cache] scan payload rows reference is stale; treating it as missing');
    return null;
  }
  const rows = normalized.cache.payload.rows;
  return Object.fromEntries(
    Object.entries(decoded).map(([key, value]) =>
      key === SCAN_ROWS_REF_FIELD ? ['rows', rows] : [key, value],
    ),
  ) as unknown as ScanPayload;
}

export async function readNormalizedMatchCache(): Promise<NormalizedMatchCache | null> {
  const redis = getRedis();
  if (!redis) {
    const cached = matchMemoryCache ?? readMatchFileCache();
    if (!cached) return null;
    return sanitizeNormalizedMatchCache(cached);
  }
  try {
    const compatible = await redisHasCompatibleSchema(redis, MATCH_CACHE_VERSION_KEY);
    if (!compatible) {
      console.warn('[cache] ignoring stale normalized match cache schema');
      return null;
    }
    const decoded = decodeNormalized(await readNormalizedRaw(redis));
    if (!decoded) return null;
    const parsed = decoded.cache;
    const sanitized = sanitizeNormalizedMatchCache(parsed);
    const compacted = compactNormalizedMatchCacheForWrite(sanitized);
    const originalSize = JSON.stringify(parsed).length;
    const compactSize = JSON.stringify(compacted).length;
    // Rewrite only when compaction actually shrinks the stored value or a
    // legacy field is present. (`parsed.matches` used to be in this check, but
    // it is always an array, so every read re-uploaded the whole cache.)
    if (compactSize < originalSize || parsed.upcomingMatches || parsed.payload?.matches || parsed.payload?.upcomingMatches) {
      await storeNormalizedMatchCache(redis, compacted);
      await redis.set(MATCH_CACHE_VERSION_KEY, MATCH_CACHE_SCHEMA_VERSION, {
        ex: LONG_TERM_CACHE_TTL_SECONDS,
      });
    }
    return sanitized;
  } catch (err) {
    console.error('[cache] normalized match redis read failed, using fallback', err);
    const cached = matchMemoryCache ?? readMatchFileCache();
    if (!cached) return null;
    return sanitizeNormalizedMatchCache(cached);
  }
}

export async function writeNormalizedMatchCache(cache: NormalizedMatchCache): Promise<void> {
  const sanitized = sanitizeNormalizedMatchCache(cache);
  const compacted = compactNormalizedMatchCacheForWrite(sanitized);
  matchMemoryCache = sanitized;
  const redis = getRedis();
  if (!redis) {
    writeMatchFileCache(sanitized);
    return;
  }
  const write = (async () => {
    try {
      await storeNormalizedMatchCache(redis, compacted);
      await redis.set(MATCH_CACHE_VERSION_KEY, MATCH_CACHE_SCHEMA_VERSION, {
        ex: LONG_TERM_CACHE_TTL_SECONDS,
      });
    } catch (err) {
      console.error('[cache] normalized match redis write failed, using fallback', err);
      writeMatchFileCache(sanitized);
    }
  })();
  // Set synchronously so a writePayload() started right after (Promise.all in
  // the refresh) waits for this write before deciding to share rows.
  pendingNormalizedWrite = write;
  try {
    await write;
  } finally {
    if (pendingNormalizedWrite === write) pendingNormalizedWrite = null;
  }
}

function matchKey(
  source: string,
  leagueId: number,
  season: number,
  providerMatchId: string,
  phase?: string,
): string {
  return `${source}|${leagueId}|${season}|${phase ?? 'main'}|${providerMatchId}`;
}

// normalizeTeamName is pure and called for every history entry on each read
// (~0.4 s of regex work per request), but there are only a few thousand
// distinct names, so memoise it. Cleared if it ever grows unexpectedly large.
const normalizedTeamNameMemo = new Map<string, string>();
const NORMALIZED_TEAM_NAME_MEMO_LIMIT = 20_000;

function normalizeTeamName(value: string): string {
  const memo = normalizedTeamNameMemo.get(value);
  if (memo !== undefined) return memo;
  const normalized = computeNormalizedTeamName(value);
  if (normalizedTeamNameMemo.size >= NORMALIZED_TEAM_NAME_MEMO_LIMIT) normalizedTeamNameMemo.clear();
  normalizedTeamNameMemo.set(value, normalized);
  return normalized;
}

function computeNormalizedTeamName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s*\([^)]*\)/g, '')
    // Remove only administrative club prefixes/suffixes. Words such as
    // "United", "City", "Athletic", and "Paulista" distinguish real clubs.
    .replace(
      /\b(?:fc|ac|sc|cf|ca|as|afc|cfc|us|rc|ud|club|paulista|football|futebol)\b/g,
      '',
    )
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type MatchLogItem = NonNullable<TeamStatRow['matchLog']>[number];

const SAME_FIXTURE_WINDOW_MS = 36 * 60 * 60 * 1000;

/**
 * One team cannot play twice within ~1.5 days, so entries in a single team's
 * log that close together with the same score are the same fixture reported
 * by different providers under different spellings ("Como 1907" vs "Como").
 * Prefers the entry whose names match the row's own team name.
 */
function dedupeTeamMatchLog(
  teamName: string,
  log: MatchLogItem[] | undefined,
): MatchLogItem[] {
  const own = normalizeTeamName(teamName);
  const matchesOwnName = (m: MatchLogItem) =>
    normalizeTeamName(m.homeTeam) === own || normalizeTeamName(m.awayTeam) === own;
  const sorted = [...(log ?? [])].sort((a, b) => b.date.localeCompare(a.date));
  const kept: MatchLogItem[] = [];
  for (const item of sorted) {
    const t = Date.parse(item.date);
    const dupIndex = kept.findIndex(
      (k) =>
        k.season === item.season &&
        Math.abs(Date.parse(k.date) - t) <= SAME_FIXTURE_WINDOW_MS &&
        ((k.homeGoals === item.homeGoals && k.awayGoals === item.awayGoals) ||
          (k.homeGoals === item.awayGoals && k.awayGoals === item.homeGoals)),
    );
    if (dupIndex === -1) kept.push(item);
    else if (!matchesOwnName(kept[dupIndex]) && matchesOwnName(item)) kept[dupIndex] = item;
  }
  return kept;
}

function sourcePriority(source?: string): number {
  return (
    {
      'api-football': 5,
      'football-data': 4,
      'football-data-couk': 3,
      thesportsdb: 2,
      mock: 1,
    }[source ?? ''] ?? 0
  );
}

function providerOwnersByLeague(
  payload: ScanPayload | undefined,
): Map<number, DataSource> {
  const owners = new Map<number, DataSource>();
  for (const row of payload?.rows ?? []) {
    const source = row.dataSource;
    if (!isRealDataSource(source)) continue;
    const current = owners.get(row.leagueId);
    if (!current || sourcePriority(source) > sourcePriority(current)) {
      owners.set(row.leagueId, source);
    }
  }
  return owners;
}

function isRealDataSource(source?: string): source is Exclude<DataSource, 'mock'> {
  return (
    source === 'api-football' ||
    source === 'football-data' ||
    source === 'football-data-couk' ||
    source === 'thesportsdb'
  );
}

function rowQualityScore(row: TeamStatRow): number {
  // Provider ownership is intentional: a richer lower-priority snapshot must
  // not resurrect a duplicate league row over the selected provider.
  let score = sourcePriority(row.dataSource) * 1000;
  score += row.teamRank !== undefined ? 30 : 0;
  score += row.nextFixture?.opponentRank !== undefined ? 15 : 0;
  score += row.nextFixture ? 25 : 0;
  score += Math.min(row.matchLog?.length ?? 0, 20) * 2;
  score += Math.min(row.seasonMatchesPlayed, 50) * 2;
  score += row.form.length > 0 ? 10 : 0;
  return score;
}

function matchQualityScore(match: NormalizedMatch): number {
  let score = sourcePriority(match.source) * 100;
  score += match.status === 'finished' ? 25 : 0;
  score += match.homeGoals !== null && match.homeGoals !== undefined ? 10 : 0;
  score += match.awayGoals !== null && match.awayGoals !== undefined ? 10 : 0;
  return score;
}

function dedupeRowKey(row: Pick<TeamStatRow, 'leagueId' | 'teamId' | 'teamName' | 'nextFixture'>): string {
  const phase = row.nextFixture?.phase ?? 'main';
  return `${row.leagueId}|${phase}|team:${normalizeTeamName(row.teamName)}`;
}

function dedupeMatchKey(
  match: Pick<
    NormalizedMatch,
    'leagueId' | 'season' | 'phase' | 'date' | 'homeTeam' | 'awayTeam'
  >,
): string {
  const phase = match.phase ?? 'main';
  const home = normalizeTeamName(match.homeTeam ?? '');
  const away = normalizeTeamName(match.awayTeam ?? '');
  const [first, second] = [home, away].sort();
  return `${match.leagueId}|${match.season}|${phase}|${match.date.slice(0, 10)}|${first}|${second}`;
}

function dedupeRows(rows: TeamStatRow[], now = new Date()): TeamStatRow[] {
  const merged = new Map<string, TeamStatRow>();
  for (const row of rows) {
    const key = dedupeRowKey(row);
    const existingKey = [...merged.entries()].find(([, existingRow]) =>
      rowsRepresentSameFixture(existingRow, row),
    )?.[0];
    const existing = existingKey ? merged.get(existingKey) : merged.get(key);
    if (!existing) {
      merged.set(key, row);
      continue;
    }
    console.warn('[cache] collapsed duplicate row key', key, {
      existing: `${existing.teamName} vs ${existing.nextFixture?.opponent ?? 'n/a'}`,
      incoming: `${row.teamName} vs ${row.nextFixture?.opponent ?? 'n/a'}`,
    });
    const preferIncoming = rowQualityScore(row) >= rowQualityScore(existing);
    merged.set(
      existingKey ?? key,
      preferIncoming ? mergeRow(existing, row, now) : mergeRow(row, existing, now),
    );
  }
  return [...merged.values()];
}

function namesLikelySame(left: string, right: string): boolean {
  const leftTokens = normalizeTeamName(left).split(' ').filter(Boolean);
  const rightTokens = normalizeTeamName(right).split(' ').filter(Boolean);
  if (leftTokens.length === 0 || rightTokens.length === 0) return false;
  return leftTokens.every((leftToken) =>
    rightTokens.some(
      (rightToken) =>
        leftToken === rightToken ||
        (leftToken.length >= 4 &&
          rightToken.length >= 4 &&
          (leftToken.startsWith(rightToken) || rightToken.startsWith(leftToken))),
    ),
  ) || rightTokens.every((rightToken) =>
    leftTokens.some(
      (leftToken) =>
        leftToken === rightToken ||
        (leftToken.length >= 4 &&
          rightToken.length >= 4 &&
          (leftToken.startsWith(rightToken) || rightToken.startsWith(leftToken))),
    ),
  );
}

function rowsRepresentSameFixture(
  left: TeamStatRow,
  right: TeamStatRow,
): boolean {
  if (!left.nextFixture || !right.nextFixture) return false;
  return (
    left.leagueId === right.leagueId &&
    (left.nextFixture.phase ?? 'main') === (right.nextFixture.phase ?? 'main') &&
    left.nextFixture.home === right.nextFixture.home &&
    left.nextFixture.date.slice(0, 16) === right.nextFixture.date.slice(0, 16) &&
    namesLikelySame(left.teamName, right.teamName) &&
    namesLikelySame(left.nextFixture.opponent, right.nextFixture.opponent)
  );
}

function dedupeMatches(matches: NormalizedMatch[]): NormalizedMatch[] {
  const merged = new Map<string, NormalizedMatch>();
  for (const match of matches) {
    const key = dedupeMatchKey(match);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, match);
      continue;
    }
    console.warn('[cache] collapsed duplicate match key', key, {
      existing: `${existing.homeTeam} vs ${existing.awayTeam}`,
      incoming: `${match.homeTeam} vs ${match.awayTeam}`,
    });
    const preferIncoming = matchQualityScore(match) >= matchQualityScore(existing);
    merged.set(
      key,
      preferIncoming ? mergeMatch(existing, match) : mergeMatch(match, existing),
    );
  }
  return [...merged.values()];
}

/**
 * The highest-priority provider that has rows for a league is that league's
 * "base". Lower-priority providers (e.g. TheSportsDB) often spell the same
 * club differently ("Como" vs "Como 1907"), which made their data appear as
 * separate teams/matches. Rename lower-priority team names to the base
 * provider's spelling so their data merges into the base league instead.
 * Only unambiguous matches are renamed.
 */
function alignTeamNamesToBaseProvider(
  payload: ScanPayload,
  reference?: ScanPayload | null,
): ScanPayload {
  const refRows = [...(reference?.rows ?? []), ...payload.rows];
  const owners = providerOwnersByLeague({ ...payload, rows: refRows });
  if (owners.size === 0) return payload;

  const baseNames = new Map<number, Set<string>>();
  const addBase = (leagueId: number, name: string | undefined) => {
    if (!name) return;
    const set = baseNames.get(leagueId) ?? new Set<string>();
    set.add(name);
    baseNames.set(leagueId, set);
  };
  for (const row of refRows) {
    const source = row.dataSource ?? reference?.source ?? payload.source;
    if (source !== owners.get(row.leagueId)) continue;
    addBase(row.leagueId, row.teamName);
    addBase(row.leagueId, row.nextFixture?.opponent);
    for (const m of row.h2hMatchLog ?? row.matchLog ?? []) {
      addBase(row.leagueId, m.homeTeam);
      addBase(row.leagueId, m.awayTeam);
    }
  }
  for (const m of [
    ...(reference?.matches ?? []),
    ...(reference?.upcomingMatches ?? []),
    ...(payload.matches ?? []),
    ...(payload.upcomingMatches ?? []),
  ]) {
    if (m.source !== owners.get(m.leagueId)) continue;
    addBase(m.leagueId, m.homeTeam);
    addBase(m.leagueId, m.awayTeam);
  }

  const resolved = new Map<string, string>();
  const canonical = (leagueId: number, source: string | undefined, name: string): string => {
    const owner = owners.get(leagueId);
    if (!name || !owner || source === owner) return name;
    const names = baseNames.get(leagueId);
    if (!names || names.has(name)) return name;
    const cacheKey = `${leagueId}|${name}`;
    const hit = resolved.get(cacheKey);
    if (hit !== undefined) return hit;
    const norm = normalizeTeamName(name);
    let candidates = [...names].filter((b) => normalizeTeamName(b) === norm);
    if (candidates.length === 0) {
      candidates = [...names].filter((b) => namesLikelySame(b, name));
    }
    const distinct = new Set(candidates.map(normalizeTeamName));
    const result = distinct.size === 1 ? candidates[0] : name;
    resolved.set(cacheKey, result);
    return result;
  };

  const alignLog = (
    leagueId: number,
    source: string | undefined,
    log: TeamStatRow['matchLog'],
  ) =>
    log?.map((m) => ({
      ...m,
      homeTeam: canonical(leagueId, source, m.homeTeam),
      awayTeam: canonical(leagueId, source, m.awayTeam),
    }));
  const alignMatch = (m: NormalizedMatch): NormalizedMatch => ({
    ...m,
    homeTeam: canonical(m.leagueId, m.source, m.homeTeam),
    awayTeam: canonical(m.leagueId, m.source, m.awayTeam),
  });

  return {
    ...payload,
    rows: payload.rows.map((row) => {
      const source = row.dataSource ?? payload.source;
      if (source === owners.get(row.leagueId)) return row;
      return {
        ...row,
        teamName: canonical(row.leagueId, source, row.teamName),
        nextFixture: row.nextFixture
          ? {
              ...row.nextFixture,
              opponent: canonical(row.leagueId, source, row.nextFixture.opponent),
            }
          : row.nextFixture,
        matchLog: alignLog(row.leagueId, source, row.matchLog),
        h2hMatchLog: alignLog(row.leagueId, source, row.h2hMatchLog),
      };
    }),
    matches: payload.matches?.map(alignMatch),
    upcomingMatches: payload.upcomingMatches?.map(alignMatch),
  };
}

const FULL_TIME_METRICS = new Set<MetricKey>([
  'scoreFT',
  'noScoreFT',
  'cleanSheetFT',
  'noCleanSheetFT',
  'bttsYes',
  'bttsNo',
  'over25',
  'under25',
]);

function fullTimeHit(key: MetricKey, teamGoals: number, oppGoals: number): boolean | null {
  switch (key) {
    case 'scoreFT': return teamGoals >= 1;
    case 'noScoreFT': return teamGoals === 0;
    case 'cleanSheetFT': return oppGoals === 0;
    case 'noCleanSheetFT': return oppGoals >= 1;
    case 'bttsYes': return teamGoals >= 1 && oppGoals >= 1;
    case 'bttsNo': return !(teamGoals >= 1 && oppGoals >= 1);
    case 'over25': return teamGoals + oppGoals > 2.5;
    case 'under25': return teamGoals + oppGoals < 2.5;
    default: return null;
  }
}

/**
 * The match log is the authoritative list of played matches (it drives the
 * "played" count and form). Metric histories can drift from it when cached
 * rows are merged across refreshes/providers (a match present in the log but
 * missing from history, or with a different fixture id), which produced e.g.
 * "score in full-time = 100%" for a team that failed to score in a logged
 * match. Rebuild each metric history from the match log: reuse the stored
 * entry when present, recompute full-time metrics from the logged score, and
 * add missing matches (half-time metrics without data stay null).
 */
function historyAlignedToMatchLog(
  teamName: string,
  key: MetricKey,
  history: MatchResult[] | undefined,
  matchLog: MatchLogItem[],
): MatchResult[] {
  const own = normalizeTeamName(teamName);
  const byId = new Map<number, MatchResult>();
  const byDay = new Map<string, MatchResult>();
  for (const item of history ?? []) {
    byId.set(item.fixtureId, item);
    byDay.set(item.date.slice(0, 10), item);
  }
  return matchLog.map((match) => {
    const existing = byId.get(match.fixtureId) ?? byDay.get(match.date.slice(0, 10));
    const home = normalizeTeamName(match.homeTeam);
    const away = normalizeTeamName(match.awayTeam);
    const isHome = home === own || (away !== own && namesLikelySame(match.homeTeam, teamName));
    const isAway = !isHome && (away === own || namesLikelySame(match.awayTeam, teamName));
    const opponent = isHome ? match.awayTeam : match.homeTeam;
    if (!isHome && !isAway) {
      return existing ?? { fixtureId: match.fixtureId, date: match.date, opponent, hit: null };
    }
    const teamGoals = isHome ? match.homeGoals : match.awayGoals;
    const oppGoals = isHome ? match.awayGoals : match.homeGoals;
    const hit = FULL_TIME_METRICS.has(key)
      ? fullTimeHit(key, teamGoals, oppGoals)
      : existing?.hit ?? null;
    return {
      ...(existing ?? {}),
      fixtureId: match.fixtureId,
      date: match.date,
      opponent: existing?.opponent ?? opponent,
      hit,
    };
  });
}

function sanitizeScanPayload(rawPayload: ScanPayload): ScanPayload {
  const payload = alignTeamNamesToBaseProvider(rawPayload);
  const now = new Date(payload.generatedAt || Date.now());
  const realRows = payload.rows.filter(
    (row) => isRealDataSource(row.dataSource),
  );
  const distinctRows = dedupeRows(realRows, now).map((row) => {
    const h2hMatchLog = dedupeTeamMatchLog(
      row.teamName,
      (row.h2hMatchLog ?? row.matchLog ?? []).filter(
        (match) =>
          match.season === payload.season ||
          match.season === payload.season - 1,
      ),
    );
    const matchLog = currentSeasonMatches(h2hMatchLog, payload.season);
    const form = formFromMatchLog(row.teamName, matchLog, payload.season);
    const season = METRIC_KEYS.reduce((acc, key) => {
      const base = row.season?.[key];
      const history = historyAlignedToMatchLog(row.teamName, key, base?.history, matchLog);
      if (history.length > 0 || base) {
        acc[key] = aggregateMetric(history, base?.impliedPercent ?? null);
      }
      return acc;
    }, {} as TeamStatRow['season']);
    const lastN = METRIC_KEYS.reduce((acc, key) => {
      const base = row.lastN?.[key] ?? row.season?.[key];
      const history = season[key]?.history ?? [];
      if (history.length > 0 || base) {
        acc[key] = aggregateMetric(
          history.slice(0, 10),
          row.lastN?.[key]?.impliedPercent ?? base?.impliedPercent ?? null,
        );
      }
      return acc;
    }, {} as TeamStatRow['lastN']);
    return {
      ...row,
      season,
      lastN,
      matchLog,
      h2hMatchLog,
      seasonMatchesPlayed: matchLog.length,
      form,
    };
  });
  const owners = providerOwnersByLeague({ ...payload, rows: distinctRows });
  const ownedRows = distinctRows.filter((row) => {
    const owner = owners.get(row.leagueId);
    return !owner || row.dataSource === owner;
  });
  const distinctMatches = new Map<string, NormalizedMatch>();
  for (const item of (payload.matches ?? []).filter(
    (match) => match.source !== 'mock',
  )) {
    const key = dedupeMatchKey(item);
    const existing = distinctMatches.get(key);
    distinctMatches.set(key, existing ? mergeMatch(existing, item) : item);
  }
  for (const item of (payload.upcomingMatches ?? []).filter(
    (match) => match.source !== 'mock',
  )) {
    const key = dedupeMatchKey(item);
    const existing = distinctMatches.get(key);
    distinctMatches.set(key, existing ? mergeMatch(existing, item) : item);
  }
  return {
    ...payload,
    rows: ownedRows,
    matches: [...distinctMatches.values()].filter((match) => match.status === 'finished'),
    upcomingMatches: [...distinctMatches.values()].filter(
      (match) => match.status !== 'finished',
    ),
  };
}

function statusRank(status: NormalizedMatch['status']): number {
  return status === 'finished' ? 4 : status === 'postponed' ? 3 : status === 'cancelled' ? 2 : 1;
}

function mergeMatch(existing: NormalizedMatch, incoming: NormalizedMatch): NormalizedMatch {
  const preferred = matchQualityScore(incoming) >= matchQualityScore(existing) ? incoming : existing;
  const secondary = preferred === incoming ? existing : incoming;
  const merged = { ...secondary, ...preferred };
  for (const [field, value] of Object.entries(incoming) as [
    keyof NormalizedMatch,
    NormalizedMatch[keyof NormalizedMatch],
  ][]) {
    const scoreField =
      field === 'homeGoals' ||
      field === 'awayGoals' ||
      field === 'homeHalfTimeGoals' ||
      field === 'awayHalfTimeGoals';
    if (value !== undefined && (!scoreField || value !== null)) {
      merged[field] = value as never;
    }
  }
  // A later provider response may correct a score, so non-null incoming
  // values intentionally replace old values instead of only filling blanks.
  if (incoming.homeGoals !== null && incoming.homeGoals !== undefined) {
    merged.homeGoals = incoming.homeGoals;
  }
  if (incoming.awayGoals !== null && incoming.awayGoals !== undefined) {
    merged.awayGoals = incoming.awayGoals;
  }
  if (incoming.homeHalfTimeGoals !== null && incoming.homeHalfTimeGoals !== undefined) {
    merged.homeHalfTimeGoals = incoming.homeHalfTimeGoals;
  }
  if (incoming.awayHalfTimeGoals !== null && incoming.awayHalfTimeGoals !== undefined) {
    merged.awayHalfTimeGoals = incoming.awayHalfTimeGoals;
  }
  // Do not let an incomplete status erase a completed match during a
  // provider's transient "NS with null score" window.
  if (
    statusRank(incoming.status) < statusRank(existing.status) &&
    existing.status === 'finished' &&
    incoming.homeGoals == null &&
    incoming.awayGoals == null
  ) {
    merged.status = existing.status;
  }
  return merged;
}

function historyFor(
  row: TeamStatRow,
  key: MetricKey,
  previous: boolean,
): MatchResult[] {
  const stat = (previous ? row.previousSeason : row.season)?.[key];
  return stat?.history ?? [];
}

/** Convert a provider payload into provider-neutral records for persistence. */
export function normalizePayloadMatches(payload: ScanPayload): NormalizedMatch[] {
  const records = new Map<string, NormalizedMatch>();
  for (const match of payload.matches ?? []) {
    const key = dedupeMatchKey(match);
    records.set(key, match);
  }
  for (const match of payload.upcomingMatches ?? []) {
    const key = dedupeMatchKey(match);
    const existing = records.get(key);
    records.set(key, existing ? mergeMatch(existing, match) : match);
  }
  for (const row of payload.rows) {
    for (const match of row.h2hMatchLog ?? row.matchLog ?? []) {
      const previous = match.season === payload.season - 1;
      const metricHits = METRIC_KEYS.reduce((acc, metric) => {
        const result = historyFor(row, metric, previous).find((item) => item.fixtureId === match.fixtureId);
        if (result) acc[metric] = result.hit;
        return acc;
      }, {} as Partial<Record<MetricKey, boolean | null>>);
      const home = row.teamName === match.homeTeam;
      const source = row.dataSource ?? payload.source;
      const record: NormalizedMatch = {
        key: matchKey(source, row.leagueId, match.season, String(match.fixtureId), match.phase),
        source,
        providerMatchId: String(match.fixtureId),
        leagueId: row.leagueId,
        season: match.season,
        phase: match.phase,
        status: 'finished',
        date: match.date,
        homeTeamId: home ? String(row.teamId) : undefined,
        awayTeamId: home ? undefined : String(row.teamId),
        homeTeam: match.homeTeam,
        awayTeam: match.awayTeam,
        homeGoals: match.homeGoals,
        awayGoals: match.awayGoals,
        updatedAt: payload.generatedAt,
        ...(home ? { homeMetricHits: metricHits } : { awayMetricHits: metricHits }),
      };
      const key = dedupeMatchKey(record);
      const existing = records.get(key);
      records.set(key, existing ? mergeMatch(existing, record) : record);
    }
    const next = row.nextFixture;
    if (next) {
      const record: NormalizedMatch = {
        key: matchKey(
          row.dataSource ?? payload.source,
          row.leagueId,
          payload.season,
          String(next.fixtureId),
          next.phase,
        ),
        source: row.dataSource ?? payload.source,
        providerMatchId: String(next.fixtureId),
        leagueId: row.leagueId,
        season: payload.season,
        phase: next.phase,
        status: 'scheduled',
        date: next.date,
        homeTeam: next.home ? row.teamName : next.opponent,
        awayTeam: next.home ? next.opponent : row.teamName,
        round: next.round,
        updatedAt: payload.generatedAt,
      };
      const key = dedupeMatchKey(record);
      const existing = records.get(key);
      records.set(key, existing ? mergeMatch(existing, record) : record);
    }
  }
  return [...records.values()];
}

function mergeHistory(
  older: MetricStat | undefined,
  newer: MetricStat | undefined,
): MetricStat | undefined {
  if (!older && !newer) return undefined;
  const byMatch = new Map<string, MatchResult>();
  for (const item of older?.history ?? []) {
    byMatch.set(`${item.fixtureId}|${item.date}`, item);
  }
  for (const item of newer?.history ?? []) {
    const key = `${item.fixtureId}|${item.date}`;
    const existing = byMatch.get(key);
    if (!existing) {
      byMatch.set(key, item);
      continue;
    }
    // A provider can temporarily return the same finished match without
    // half-time scores. Keep the cached result when it contains the richer
    // first- and second-half data.
    const existingHasHalfTime =
      [existing.teamFirstHalfGoals, existing.opponentFirstHalfGoals,
        existing.teamSecondHalfGoals, existing.opponentSecondHalfGoals]
        .every((value) => typeof value === 'number' && Number.isFinite(value));
    const incomingHasHalfTime =
      [item.teamFirstHalfGoals, item.opponentFirstHalfGoals,
        item.teamSecondHalfGoals, item.opponentSecondHalfGoals]
        .every((value) => typeof value === 'number' && Number.isFinite(value));
    if (!existingHasHalfTime || incomingHasHalfTime) {
      byMatch.set(key, item);
    }
  }
  const history = [...byMatch.values()].sort((a, b) => b.date.localeCompare(a.date));
  return aggregateMetric(history, newer?.impliedPercent ?? older?.impliedPercent ?? null);
}

function matchLogKey(match: NonNullable<TeamStatRow['matchLog']>[number]): string {
  return [
    match.season,
    match.date.slice(0, 10),
    normalizeTeamName(match.homeTeam),
    normalizeTeamName(match.awayTeam),
  ].join('|');
}

function currentSeasonMatches(
  matchLog: TeamStatRow['matchLog'],
  season?: number,
): NonNullable<TeamStatRow['matchLog']> {
  const matches = matchLog ?? [];
  const currentSeason =
    season ??
    matches.reduce(
      (latest, match) => Math.max(latest, match.season),
      Number.NEGATIVE_INFINITY,
    );
  return matches
    .filter((match) => match.season === currentSeason)
    .sort((a, b) => b.date.localeCompare(a.date));
}

function formFromMatchLog(
  teamName: string,
  matchLog: TeamStatRow['matchLog'],
  season?: number,
): TeamStatRow['form'] {
  return currentSeasonMatches(matchLog, season).slice(0, 5).map((item) => {
    const teamIsHome =
      normalizeTeamName(item.homeTeam) === normalizeTeamName(teamName);
    return outcomeFor(
      teamIsHome ? item.homeGoals : item.awayGoals,
      teamIsHome ? item.awayGoals : item.homeGoals,
    );
  });
}

function mergeRow(older: TeamStatRow, newer: TeamStatRow, now: Date): TeamStatRow {
  const preferred = rowQualityScore(newer) >= rowQualityScore(older) ? newer : older;
  const secondary = preferred === newer ? older : newer;
  const sourceChanged =
    sourcePriority(preferred.dataSource) !== sourcePriority(secondary.dataSource);
  const season = METRIC_KEYS.reduce((acc, key) => {
    const stat = mergeHistory(older.season?.[key], newer.season?.[key]);
    if (stat) acc[key] = stat;
    return acc;
  }, {} as TeamStatRow['season']);
  const previousSeason = METRIC_KEYS.reduce((acc, key) => {
    const stat = mergeHistory(older.previousSeason?.[key], newer.previousSeason?.[key]);
    if (stat) acc[key] = stat;
    return acc;
  }, {} as NonNullable<TeamStatRow['previousSeason']>);
  const lastN = METRIC_KEYS.reduce((acc, key) => {
    const current = season[key];
    if (current) {
      const implied =
        newer.lastN?.[key]?.impliedPercent ??
        older.lastN?.[key]?.impliedPercent ??
        null;
      acc[key] = aggregateMetric(current.history.slice(0, 10), implied);
    }

    return acc;
  }, {} as TeamStatRow['lastN']);
  const logs = new Map<string, NonNullable<TeamStatRow['h2hMatchLog']>[number]>();
  // Stats, form and played count must come from the base (higher-priority)
  // provider only. Mixing in another provider's log adds the same fixtures
  // under different ids/names and can drop base fixtures from stat history.
  // The lower-priority log is used only when the base row has none.
  const preferredLog = preferred.h2hMatchLog ?? preferred.matchLog ?? [];
  const logSources = sourceChanged
    ? [preferredLog.length > 0 ? preferredLog : (secondary.h2hMatchLog ?? secondary.matchLog ?? [])]
    : [older.h2hMatchLog ?? older.matchLog ?? [], newer.h2hMatchLog ?? newer.matchLog ?? []];
  for (const source of logSources) {
    for (const item of source) logs.set(matchLogKey(item), item);
  }
  const next =
    newer.nextFixture && new Date(newer.nextFixture.date).getTime() >= now.getTime()
      ? newer.nextFixture
      : older.nextFixture && new Date(older.nextFixture.date).getTime() >= now.getTime()
        ? older.nextFixture
        : undefined;
  const selectedSeason = sourceChanged ? preferred.season : season;
  const selectedPreviousSeason = sourceChanged ? preferred.previousSeason : previousSeason;
  const mergedH2HMatchLog = dedupeTeamMatchLog(preferred.teamName, [...logs.values()]);
  const currentMatchLog = currentSeasonMatches(mergedH2HMatchLog);
  const previousIds = new Set(
    selectedPreviousSeason?.scoreFT?.history.map((item) => item.fixtureId) ?? [],
  );
  const form = formFromMatchLog(preferred.teamName, currentMatchLog);
  return {
    ...secondary,
    ...preferred,
    season: sourceChanged ? preferred.season : season,
    lastN: sourceChanged ? preferred.lastN : lastN,
    previousSeason: sourceChanged
      ? preferred.previousSeason
      : Object.keys(previousSeason).length > 0
        ? previousSeason
        : undefined,
    seasonMatchesPlayed: currentMatchLog.length,
    previousSeasonMatchesPlayed: previousIds.size || undefined,
    form:
      form.length > 0
        ? form
        : preferred.form.length > 0
          ? preferred.form
          : secondary.form,
    matchLog: currentMatchLog,
    h2hMatchLog: mergedH2HMatchLog,
    nextFixture: next,
  };
}

function enrichRowFromCachedMatches(
  row: TeamStatRow,
  matches: NormalizedMatch[],
  payloadSource: ScanPayload['source'],
): TeamStatRow {
  const phase = row.nextFixture?.phase ?? 'main';
  const teamName = row.teamName.toLowerCase();
  const source = row.dataSource ?? payloadSource;
  const cachedLog = matches
    .filter(
      (match) =>
        match.source === source &&
        match.leagueId === row.leagueId &&
        match.status === 'finished' &&
        (match.phase ?? 'main') === phase &&
        (match.homeTeam.toLowerCase() === teamName ||
          match.awayTeam.toLowerCase() === teamName),
    )
    .map((match) => ({
      fixtureId: Number(match.providerMatchId),
      date: match.date,
      season: match.season,
      phase: match.phase,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      homeGoals: match.homeGoals ?? 0,
      awayGoals: match.awayGoals ?? 0,
    }));
  const byId = new Map<string, NonNullable<TeamStatRow['h2hMatchLog']>[number]>();
  for (const item of row.h2hMatchLog ?? row.matchLog ?? []) {
    byId.set(matchLogKey(item), item);
  }
  for (const item of cachedLog) byId.set(matchLogKey(item), item);
  const mergedH2HMatchLog = dedupeTeamMatchLog(row.teamName, [...byId.values()]);
  const currentMatches = currentSeasonMatches(mergedH2HMatchLog);
  const form = formFromMatchLog(row.teamName, currentMatches);
  return {
    ...row,
    seasonMatchesPlayed: currentMatches.length,
    form,
    matchLog: currentMatches,
    h2hMatchLog: mergedH2HMatchLog,
  };
}

function hasCompleteHalfTimeData(match: NormalizedMatch): boolean {
  return (
    typeof match.homeGoals === 'number' &&
    Number.isFinite(match.homeGoals) &&
    typeof match.awayGoals === 'number' &&
    Number.isFinite(match.awayGoals) &&
    typeof match.homeHalfTimeGoals === 'number' &&
    Number.isFinite(match.homeHalfTimeGoals) &&
    typeof match.awayHalfTimeGoals === 'number' &&
    Number.isFinite(match.awayHalfTimeGoals)
  );
}

function historyMatchKey(
  leagueId: number,
  match: NonNullable<TeamStatRow['matchLog']>[number],
): string {
  return dedupeMatchKey({
    leagueId,
    season: match.season,
    phase: match.phase,
    date: match.date,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
  });
}

function rowContainsProtectedMatch(
  row: TeamStatRow,
  protectedMatchKeys: Set<string>,
): boolean {
  return (row.h2hMatchLog ?? row.matchLog ?? []).some((match) =>
    protectedMatchKeys.has(historyMatchKey(row.leagueId, match)),
  );
}

function protectedHistoryKeysForRow(
  row: TeamStatRow,
  protectedMatchKeys: Set<string>,
): Set<string> {
  return new Set(
    (row.h2hMatchLog ?? row.matchLog ?? [])
      .filter((match) => protectedMatchKeys.has(historyMatchKey(row.leagueId, match)))
      .map((match) => `${match.fixtureId}|${match.date}`),
  );
}

function removeProtectedHistory(
  stat: MetricStat | undefined,
  protectedHistoryKeys: Set<string>,
): MetricStat | undefined {
  if (!stat) return undefined;
  const history = stat.history.filter(
    (item) => !protectedHistoryKeys.has(`${item.fixtureId}|${item.date}`),
  );
  return aggregateMetric(history, stat.impliedPercent);
}

function removeProtectedTsdbHistory(
  row: TeamStatRow,
  protectedMatchKeys: Set<string>,
): TeamStatRow {
  if (row.dataSource !== 'thesportsdb') return row;
  const protectedHistoryKeys = protectedHistoryKeysForRow(row, protectedMatchKeys);
  if (protectedHistoryKeys.size === 0) return row;

  const season = METRIC_KEYS.reduce((acc, key) => {
    const stat = removeProtectedHistory(row.season?.[key], protectedHistoryKeys);
    if (stat) acc[key] = stat;
    return acc;
  }, {} as TeamStatRow['season']);
  const previousSeason = METRIC_KEYS.reduce((acc, key) => {
    const stat = removeProtectedHistory(
      row.previousSeason?.[key],
      protectedHistoryKeys,
    );
    if (stat) acc[key] = stat;
    return acc;
  }, {} as NonNullable<TeamStatRow['previousSeason']>);
  const lastN = METRIC_KEYS.reduce((acc, key) => {
    const stat = season[key];
    if (stat) {
      acc[key] = aggregateMetric(
        stat.history.slice(0, 10),
        row.lastN?.[key]?.impliedPercent ?? stat.impliedPercent,
      );
    }
    return acc;
  }, {} as TeamStatRow['lastN']);
  const h2hMatchLog = (row.h2hMatchLog ?? row.matchLog ?? []).filter(
    (match) => !protectedMatchKeys.has(historyMatchKey(row.leagueId, match)),
  );
  const currentMatchLog = currentSeasonMatches(h2hMatchLog);

  return {
    ...row,
    season,
    lastN,
    previousSeason,
    seasonMatchesPlayed: currentMatchLog.length,
    previousSeasonMatchesPlayed: previousSeason
      ? previousSeason.scoreFT?.history.length
      : undefined,
    form: formFromMatchLog(row.teamName, currentMatchLog),
    matchLog: currentMatchLog,
    h2hMatchLog,
  };
}

/** Merge today's provider snapshot into the retained two-season cache. */
export function mergeNormalizedMatchCache(
  existing: NormalizedMatchCache | null,
  payload: ScanPayload,
  now: Date = new Date(),
): NormalizedMatchCache {
  const protectedRichMatchKeys = new Set<string>();
  for (const match of [
    ...(existing?.matches ?? []),
    ...(existing?.upcoming ?? []),
    ...(existing?.payload?.matches ?? []),
    ...(existing?.payload?.upcomingMatches ?? []),
  ]) {
    if (match.status === 'finished' && hasCompleteHalfTimeData(match)) {
      protectedRichMatchKeys.add(dedupeMatchKey(match));
    }
  }
  const sourcedPayload: ScanPayload = alignTeamNamesToBaseProvider({
    ...payload,
    rows: payload.rows.map((row) =>
      removeProtectedTsdbHistory(
        {
          ...row,
          dataSource: row.dataSource ?? payload.source,
        },
        protectedRichMatchKeys,
      ),
    ),
  }, existing?.payload
    ? {
        ...existing.payload,
        matches: [...(existing.payload.matches ?? []), ...(existing.matches ?? [])],
      }
    : null);
  const incomingMatches = normalizePayloadMatches(sourcedPayload);
  // A provider's current fixture snapshot is authoritative for the leagues it
  // successfully refreshed. Remove old scheduled records from those
  // provider/league pairs before adding the new snapshot; otherwise a fixture
  // that was cancelled or corrected upstream can survive in this cache for
  // years. Incomplete leagues are deliberately excluded so rate limiting does
  // not erase valid cached data.
  const refreshedProviderLeagues = new Set<string>();
  for (const match of incomingMatches) {
    if (isRealDataSource(match.source)) {
      refreshedProviderLeagues.add(`${match.source}|${match.leagueId}`);
    }
  }
  for (const row of sourcedPayload.rows) {
    const source = row.dataSource ?? sourcedPayload.source;
    if (isRealDataSource(source)) {
      refreshedProviderLeagues.add(`${source}|${row.leagueId}`);
    }
  }
  const incompleteLeagues = new Set(payload.incompleteLeagueIds ?? []);
  const refreshedLeagueIds = new Set<number>();
  if (isRealDataSource(sourcedPayload.source)) {
    for (const leagueId of sourcedPayload.fetchedLeagueIds ?? []) {
      if (!incompleteLeagues.has(leagueId)) {
        refreshedLeagueIds.add(leagueId);
      }
    }
  }
  for (const match of incomingMatches) {
    if (!incompleteLeagues.has(match.leagueId)) {
      refreshedLeagueIds.add(match.leagueId);
    }
  }
  for (const row of sourcedPayload.rows) {
    if (!incompleteLeagues.has(row.leagueId)) {
      refreshedLeagueIds.add(row.leagueId);
    }
  }
  const mergedMatches = new Map<string, NormalizedMatch>();
  for (const item of existing?.matches ?? []) {
    const providerLeague = `${item.source}|${item.leagueId}`;
    if (
      item.status !== 'finished' &&
      (refreshedProviderLeagues.has(providerLeague) ||
        refreshedLeagueIds.has(item.leagueId)) &&
      !incompleteLeagues.has(item.leagueId)
    ) {
      continue;
    }
    mergedMatches.set(item.key, item);
  }
  for (const item of incomingMatches) {
    if (
      item.source === 'thesportsdb' &&
      item.status === 'finished' &&
      !hasCompleteHalfTimeData(item) &&
      protectedRichMatchKeys.has(dedupeMatchKey(item))
    ) {
      continue;
    }
    const old = mergedMatches.get(item.key);
    mergedMatches.set(item.key, old ? mergeMatch(old, item) : item);
  }
  // Older builds could label TheSportsDB matches with the current season
  // number although they were played before the league's current season
  // started (e.g. J1's Feb–Jun 2026 special season vs. the 2026-27 season).
  // Those leaked into team match logs, inflating "played" and polluting form
  // and H2H. Relabel them as previous-season history.
  for (const [key, item] of [...mergedMatches.entries()]) {
    if (item.source !== 'thesportsdb' || item.season !== payload.season) continue;
    const { startIso } = leagueSeasonInfo(item.leagueId, now, payload.season);
    if (item.date >= startIso) continue;
    const relabeled: NormalizedMatch = {
      ...item,
      season: payload.season - 1,
      key: matchKey(
        item.source,
        item.leagueId,
        payload.season - 1,
        item.providerMatchId,
        item.phase,
      ),
    };
    mergedMatches.delete(key);
    const existingPrevious = mergedMatches.get(relabeled.key);
    mergedMatches.set(
      relabeled.key,
      existingPrevious ? mergeMatch(existingPrevious, relabeled) : relabeled,
    );
  }
  const cutoff = now.getTime() + 7 * 24 * 60 * 60 * 1000;
  const matches = [...mergedMatches.values()].filter(
    (item) =>
      item.season === payload.season ||
      item.season === payload.season - 1,
  );
  const upcoming = matches.filter(
    (item) =>
      item.status !== 'finished' &&
      new Date(item.date).getTime() >= now.getTime() &&
      new Date(item.date).getTime() <= cutoff,
  );
  const oldPayload =
    existing?.payload && existing.payload.season === sourcedPayload.season
      ? existing.payload
      : null;
  const rows = new Map<string, TeamStatRow>();
  for (const row of oldPayload?.rows ?? []) {
    const source = row.dataSource ?? oldPayload?.source;
    const providerLeague = `${source}|${row.leagueId}`;
    if (
      isRealDataSource(source) &&
      (refreshedProviderLeagues.has(providerLeague) ||
        refreshedLeagueIds.has(row.leagueId)) &&
      !incompleteLeagues.has(row.leagueId) &&
      !rowContainsProtectedMatch(row, protectedRichMatchKeys)
    ) {
      continue;
    }
    rows.set(dedupeRowKey(row), row);
  }
  for (const row of sourcedPayload.rows) {
    const key = dedupeRowKey(row);
    const old = rows.get(key);
    if (!old) {
      rows.set(key, row);
      continue;
    }
    const preferIncoming = rowQualityScore(row) >= rowQualityScore(old);
    rows.set(
      key,
      preferIncoming ? mergeRow(old, row, now) : mergeRow(row, old, now),
    );
  }
  const mergedPayload: ScanPayload = {
    ...sourcedPayload,
    matches,
    rows: [...rows.values()].map((row) => {
      const enriched = enrichRowFromCachedMatches(row, matches, payload.source);
      const nextFixture =
        enriched.nextFixture &&
        new Date(enriched.nextFixture.date).getTime() >= now.getTime()
          ? enriched.nextFixture
          : undefined;
      return { ...enriched, nextFixture };
    }),
    upcomingMatches: upcoming,
  };
  const sanitizedMergedPayload = sanitizeScanPayload(mergedPayload);
  return {
    version: 1,
    currentSeason: payload.season,
    previousSeason: payload.season - 1,
    generatedAt: payload.generatedAt,
    matches: sanitizedMergedPayload.matches ?? [],
    upcoming: sanitizedMergedPayload.upcomingMatches ?? [],
    payload: sanitizedMergedPayload,
  };
}
function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  // Stored values are already ASCII (gzip+base64 strings, numbers), so skip
  // Upstash's default base64 response encoding, which adds ~33% to every read.
  return new Redis({ url, token, responseEncoding: false });
}

function decodeRedisPayload(data: ScanPayload | string | null): ScanPayload | null {
  if (!data) return null;
  if (typeof data !== 'string') return data;
  if (!data.startsWith(COMPRESSED_PAYLOAD_PREFIX)) return null;

  const compressed = Buffer.from(
    data.slice(COMPRESSED_PAYLOAD_PREFIX.length),
    'base64',
  );
  return JSON.parse(gunzipSync(compressed).toString('utf8')) as ScanPayload;
}

export async function readPayload(): Promise<ScanPayload | null> {
  const redis = getRedis();
  if (!redis) {
    const cached = memoryCache ?? readFileCache();
    return cached ? sanitizeScanPayload(cached) : null;
  }
  try {
    const compatible = await redisHasCompatibleSchema(redis, CACHE_VERSION_KEY);
    if (!compatible) {
      console.warn('[cache] ignoring stale scan payload cache schema');
      return null;
    }
    const decoded = await readStoredScanPayload(redis);
    if (!decoded) return null;
    const sanitized = sanitizeScanPayload(decoded);
    const compacted = compactScanPayloadForRedis(sanitized);
    const originalSize = JSON.stringify(decoded).length;
    const compactSize = JSON.stringify(compacted).length;
    if (compactSize < originalSize || decoded.matches || decoded.upcomingMatches) {
      await storeScanPayload(redis, compacted);
      await redis.set(CACHE_VERSION_KEY, CACHE_SCHEMA_VERSION, {
        ex: SCAN_PAYLOAD_TTL_SECONDS,
      });
    }
    return sanitized;
  } catch (err) {
    console.error('[cache] read failed, using file/memory fallback', err);
    const cached = memoryCache ?? readFileCache();
    return cached ? sanitizeScanPayload(cached) : null;
  }
}

export async function writePayload(payload: ScanPayload): Promise<void> {
  const sanitized = sanitizeScanPayload(payload);
  const compacted = compactScanPayloadForRedis(sanitized);
  memoryCache = sanitized;
  const redis = getRedis();
  if (!redis) {
    writeFileCache(sanitized);
    return;
  }
  try {
    // Keep for 3 days; the daily cron refreshes it every morning.
    await storeScanPayload(redis, compacted);
    await redis.set(CACHE_VERSION_KEY, CACHE_SCHEMA_VERSION, {
      ex: SCAN_PAYLOAD_TTL_SECONDS,
    });
  } catch (err) {
    console.error('[cache] write failed (kept in memory)', err);
  }
}

/** Reset only refreshStatus; do not sanitize, merge, or rewrite cached data. */
export async function resetPayloadRefreshStatus(
  date: string,
): Promise<ScanPayload> {
  const redis = getRedis();
  let payload: ScanPayload | null = null;
  if (redis) {
    const compatible = await redisHasCompatibleSchema(redis, CACHE_VERSION_KEY);
    if (!compatible) throw new Error('Cached scan payload schema is incompatible');
    payload = await readStoredScanPayload(redis);
  } else {
    payload = memoryCache ?? readFileCache();
  }
  if (!payload) throw new Error('No cached payload is available to reset');

  const resetPayload: ScanPayload = {
    ...payload,
    refreshStatus: {
      date,
      attemptedLeagueIds: [],
      completedLeagueIds: [],
      failedLeagueIds: [],
      unavailableLeagueIds: [],
      complete: false,
      skipped: false,
    },
  };
  memoryCache = resetPayload;
  if (!redis) {
    writeFileCache(resetPayload);
    return resetPayload;
  }
  const compacted = compactScanPayloadForRedis(sanitizeScanPayload(resetPayload));
  await storeScanPayload(redis, compacted);
  return resetPayload;
}

function compactScanPayloadForRedis(payload: ScanPayload): ScanPayload {
  const { matches: _matches, upcomingMatches: _upcomingMatches, ...rest } = payload;
  return rest;
}


async function compactRedisPayloadIfNeeded<T>(
  redis: Redis,
  key: string,
  value: T,
  compact: (input: T) => T,
): Promise<T> {
  const compacted = compact(value);
  const original = JSON.stringify(value);
  const normalized = JSON.stringify(compacted);
  if (normalized.length >= original.length) return value;
  const compressed = gzipSync(normalized).toString('base64');
  await redis.set(key, `${COMPRESSED_PAYLOAD_PREFIX}${compressed}`, {
    ex: LONG_TERM_CACHE_TTL_SECONDS,
  });
  return compacted;
}

async function compactRedisScanPayloadIfNeeded(
  redis: Redis,
  payload: ScanPayload,
): Promise<ScanPayload> {
  const compacted = compactScanPayloadForRedis(payload);
  const original = JSON.stringify(payload);
  const normalized = JSON.stringify(compacted);
  if (normalized.length >= original.length) return payload;
  const compressed = gzipSync(normalized).toString('base64');
  await redis.set(CACHE_KEY, `${COMPRESSED_PAYLOAD_PREFIX}${compressed}`, {
    ex: 60 * 60 * 24 * 3,
  });
  return compacted;
}

async function compactRedisMatchCacheIfNeeded(
  redis: Redis,
  cache: NormalizedMatchCache,
): Promise<NormalizedMatchCache> {
  const compacted = compactNormalizedMatchCacheForWrite(cache);
  const original = JSON.stringify(cache);
  const normalized = JSON.stringify(compacted);
  if (normalized.length >= original.length) return cache;
  const compressed = gzipSync(normalized).toString('base64');
  await redis.set(MATCH_CACHE_KEY, `${COMPRESSED_PAYLOAD_PREFIX}${compressed}`, {
    ex: LONG_TERM_CACHE_TTL_SECONDS,
  });
  return compacted;
}

const PROVIDER_FLAG_PREFIX = 'sport-advisor:provider-flag:';
const providerFlagMemory = new Map<string, number>();

/**
 * Short-lived provider hint (e.g. "this plan cannot access this season").
 * Failures are treated as "flag not set" so the caller keeps its normal flow.
 */
export async function readProviderFlag(name: string): Promise<boolean> {
  const memoryExpiry = providerFlagMemory.get(name);
  if (memoryExpiry !== undefined && memoryExpiry > Date.now()) return true;
  const redis = getRedis();
  if (!redis) return false;
  try {
    return (await redis.get(`${PROVIDER_FLAG_PREFIX}${name}`)) !== null;
  } catch (err) {
    console.warn('[cache] provider flag read failed', err);
    return false;
  }
}

export async function writeProviderFlag(name: string, ttlSeconds: number): Promise<void> {
  providerFlagMemory.set(name, Date.now() + ttlSeconds * 1000);
  const redis = getRedis();
  if (!redis) return;
  try {
    await redis.set(`${PROVIDER_FLAG_PREFIX}${name}`, 1, { ex: ttlSeconds });
  } catch (err) {
    console.warn('[cache] provider flag write failed', err);
  }
}
