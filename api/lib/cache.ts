import { Redis } from '@upstash/redis';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { ScanPayload } from '../../shared/types.js';

const CACHE_KEY = 'sport-advisor:scan-payload';
const TSDB_EVENTS_CACHE_KEY = 'sport-advisor:tsdb-events-cache';
const COMPRESSED_PAYLOAD_PREFIX = 'gzip:';

// In-memory fallback so the app works locally without Upstash configured.
let memoryCache: ScanPayload | null = null;

// When Upstash isn't configured (typical local dev), persist to a file so the
// cache is SHARED across processes (e.g. `npm run fetch:latest` writing it and
// the `dev:api` server reading it) and survives `tsx watch` restarts. Without
// this the in-memory cache would be per-process, so a refresh in one process
// would never be visible to the server serving /api/scan → stale mock data.
const FILE_CACHE_PATH =
  process.env.LOCAL_CACHE_FILE || join(tmpdir(), 'sport-advisor-cache.json');
const TSDB_EVENTS_FILE_CACHE_PATH =
  process.env.LOCAL_TSDB_EVENTS_CACHE_FILE || join(tmpdir(), 'sport-advisor-tsdb-events-cache.json');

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
  lastRoundFetched: number;
  events: unknown[];
  h2hSeasonStr?: string;
  h2hLastRoundFetched?: number;
  h2hComplete?: boolean;
  h2hEvents?: unknown[];
}
type TsdbEventsCacheFile = Record<string, TsdbLeagueEventsCache>;

let tsdbEventsMemoryCache: TsdbEventsCacheFile | null = null;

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

export async function readTsdbLeagueEvents(
  tsdbLeagueId: string,
): Promise<TsdbLeagueEventsCache | null> {
  const redis = getRedis();
  if (!redis) {
    const all = tsdbEventsMemoryCache ?? readTsdbEventsFileCache();
    return all?.[tsdbLeagueId] ?? null;
  }
  try {
    const all = await redis.get<TsdbEventsCacheFile>(TSDB_EVENTS_CACHE_KEY);
    return all?.[tsdbLeagueId] ?? null;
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
    const all = (await redis.get<TsdbEventsCacheFile>(TSDB_EVENTS_CACHE_KEY)) ?? {};
    all[tsdbLeagueId] = entry;
    // Keep for 30 days — this is season-long match history, not the daily
    // scan payload, so it should long outlive the 3-day scan cache TTL.
    await redis.set(TSDB_EVENTS_CACHE_KEY, all, { ex: 60 * 60 * 24 * 30 });
  } catch (err) {
    console.error('[cache] tsdb events redis write failed (kept in memory)', err);
    const all = tsdbEventsMemoryCache ?? readTsdbEventsFileCache() ?? {};
    all[tsdbLeagueId] = entry;
    tsdbEventsMemoryCache = all;
    writeTsdbEventsFileCache(all);
  }
}

function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token });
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
  if (!redis) return memoryCache ?? readFileCache();
  try {
    const data = await redis.get<ScanPayload | string>(CACHE_KEY);
    return decodeRedisPayload(data);
  } catch (err) {
    console.error('[cache] read failed, using file/memory fallback', err);
    return memoryCache ?? readFileCache();
  }
}

export async function writePayload(payload: ScanPayload): Promise<void> {
  memoryCache = payload;
  const redis = getRedis();
  if (!redis) {
    writeFileCache(payload);
    return;
  }
  try {
    // Keep for 3 days; the daily cron refreshes it every morning.
    const compressed = gzipSync(JSON.stringify(payload)).toString('base64');
    await redis.set(CACHE_KEY, `${COMPRESSED_PAYLOAD_PREFIX}${compressed}`, {
      ex: 60 * 60 * 24 * 3,
    });
  } catch (err) {
    console.error('[cache] write failed (kept in memory)', err);
  }
}
