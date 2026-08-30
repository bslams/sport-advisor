import { Redis } from '@upstash/redis';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  METRIC_KEYS,
  type MatchResult,
  type MetricKey,
  type MetricStat,
  type NormalizedMatch,
  type ScanPayload,
  type TeamStatRow,
} from '../../shared/types.js';
import { aggregateMetric } from '../../shared/stats.js';

const CACHE_KEY = 'sport-advisor:scan-payload';
const TSDB_EVENTS_CACHE_KEY = 'sport-advisor:tsdb-events-cache';
const MATCH_CACHE_KEY = 'sport-advisor:normalized-match-cache';
const COMPRESSED_PAYLOAD_PREFIX = 'gzip:';
const LONG_TERM_CACHE_TTL_SECONDS = 60 * 60 * 24 * 365 * 10;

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

export async function readTsdbLeagueEvents(
  tsdbLeagueId: string,
): Promise<TsdbLeagueEventsCache | null> {
  const redis = getRedis();
  if (!redis) {
    const all = tsdbEventsMemoryCache ?? readTsdbEventsFileCache();
    return all?.[tsdbLeagueId] ?? null;
  }
  try {
    const cached = await redis.get<TsdbEventsCacheFile | string>(TSDB_EVENTS_CACHE_KEY);
    if (!cached) return null;

    const all = parseTsdbEventsCache(cached);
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
    const cached = await redis.get<TsdbEventsCacheFile | string>(TSDB_EVENTS_CACHE_KEY);
    const all = cached ? parseTsdbEventsCache(cached) : {};
    all[tsdbLeagueId] = entry;
    // Keep season-long event history for 10 years, separate from the
    // short-lived daily scan payload.
    const compressed = gzipSync(JSON.stringify(all)).toString('base64');
    await redis.set(TSDB_EVENTS_CACHE_KEY, `${COMPRESSED_PAYLOAD_PREFIX}${compressed}`, {
      ex: LONG_TERM_CACHE_TTL_SECONDS,
    });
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

export async function readNormalizedMatchCache(): Promise<NormalizedMatchCache | null> {
  const redis = getRedis();
  if (!redis) return matchMemoryCache ?? readMatchFileCache();
  try {
    const data = await redis.get<NormalizedMatchCache | string>(MATCH_CACHE_KEY);
    if (!data) return null;
    if (typeof data !== 'string') return data;
    if (!data.startsWith(COMPRESSED_PAYLOAD_PREFIX)) return null;
    return JSON.parse(
      gunzipSync(Buffer.from(data.slice(COMPRESSED_PAYLOAD_PREFIX.length), 'base64')).toString(
        'utf8',
      ),
    ) as NormalizedMatchCache;
  } catch (err) {
    console.error('[cache] normalized match redis read failed, using fallback', err);
    return matchMemoryCache ?? readMatchFileCache();
  }
}

export async function writeNormalizedMatchCache(cache: NormalizedMatchCache): Promise<void> {
  matchMemoryCache = cache;
  const redis = getRedis();
  if (!redis) {
    writeMatchFileCache(cache);
    return;
  }
  try {
    const compressed = gzipSync(JSON.stringify(cache)).toString('base64');
    await redis.set(MATCH_CACHE_KEY, `${COMPRESSED_PAYLOAD_PREFIX}${compressed}`, {
      ex: LONG_TERM_CACHE_TTL_SECONDS,
    });
  } catch (err) {
    console.error('[cache] normalized match redis write failed, using fallback', err);
    writeMatchFileCache(cache);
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

function statusRank(status: NormalizedMatch['status']): number {
  return status === 'finished' ? 4 : status === 'postponed' ? 3 : status === 'cancelled' ? 2 : 1;
}

function mergeMatch(existing: NormalizedMatch, incoming: NormalizedMatch): NormalizedMatch {
  const merged = { ...existing };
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
  for (const match of payload.matches ?? []) records.set(match.key, match);
  for (const match of payload.upcomingMatches ?? []) records.set(match.key, match);
  for (const row of payload.rows) {
    for (const match of row.matchLog ?? []) {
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
      const existing = records.get(record.key);
      records.set(record.key, existing ? mergeMatch(existing, record) : record);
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
      const existing = records.get(record.key);
      records.set(record.key, existing ? mergeMatch(existing, record) : record);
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
  for (const item of older?.history ?? []) byMatch.set(`${item.fixtureId}|${item.date}`, item);
  for (const item of newer?.history ?? []) byMatch.set(`${item.fixtureId}|${item.date}`, item);
  const history = [...byMatch.values()].sort((a, b) => b.date.localeCompare(a.date));
  return aggregateMetric(history, newer?.impliedPercent ?? older?.impliedPercent ?? null);
}

function mergeRow(older: TeamStatRow, newer: TeamStatRow, now: Date): TeamStatRow {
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
  const logs = new Map<number, NonNullable<TeamStatRow['matchLog']>[number]>();
  for (const item of older.matchLog ?? []) logs.set(item.fixtureId, item);
  for (const item of newer.matchLog ?? []) logs.set(item.fixtureId, item);
  const next = newer.nextFixture && new Date(newer.nextFixture.date).getTime() >= now.getTime()
    ? newer.nextFixture
    : older.nextFixture && new Date(older.nextFixture.date).getTime() >= now.getTime()
      ? older.nextFixture
      : newer.nextFixture;
  const currentIds = new Set(season.scoreFT?.history.map((item) => item.fixtureId) ?? []);
  const previousIds = new Set(previousSeason.scoreFT?.history.map((item) => item.fixtureId) ?? []);
  return {
    ...older,
    ...newer,
    season,
    lastN,
    previousSeason: Object.keys(previousSeason).length > 0 ? previousSeason : undefined,
    seasonMatchesPlayed: currentIds.size,
    previousSeasonMatchesPlayed: previousIds.size || undefined,
    form: newer.form.length > 0 ? newer.form : older.form,
    matchLog: [...logs.values()].sort((a, b) => b.date.localeCompare(a.date)),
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
  if (cachedLog.length === 0) return row;

  const byId = new Map<number, NonNullable<TeamStatRow['matchLog']>[number]>();
  for (const item of row.matchLog ?? []) byId.set(item.fixtureId, item);
  for (const item of cachedLog) byId.set(item.fixtureId, item);
  return {
    ...row,
    matchLog: [...byId.values()].sort((a, b) => b.date.localeCompare(a.date)),
  };
}

/** Merge today's provider snapshot into the retained two-season cache. */
export function mergeNormalizedMatchCache(
  existing: NormalizedMatchCache | null,
  payload: ScanPayload,
  now: Date = new Date(),
): NormalizedMatchCache {
  const incomingMatches = normalizePayloadMatches(payload);
  const mergedMatches = new Map<string, NormalizedMatch>();
  for (const item of existing?.matches ?? []) mergedMatches.set(item.key, item);
  for (const item of incomingMatches) {
    const old = mergedMatches.get(item.key);
    mergedMatches.set(item.key, old ? mergeMatch(old, item) : item);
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
    existing?.payload && existing.payload.season === payload.season
      ? existing.payload
      : null;
  const rows = new Map<string, TeamStatRow>();
  for (const row of oldPayload?.rows ?? []) {
    rows.set(
      `${row.dataSource ?? oldPayload.source}|${row.leagueId}|${row.teamId}|${row.leagueName}`,
      row,
    );
  }
  for (const row of payload.rows) {
    const key = `${row.dataSource ?? payload.source}|${row.leagueId}|${row.teamId}|${row.leagueName}`;
    const old = rows.get(key);
    rows.set(key, old ? mergeRow(old, row, now) : row);
  }
  const mergedPayload: ScanPayload = {
    ...payload,
    rows: [...rows.values()].map((row) =>
      enrichRowFromCachedMatches(row, matches, payload.source),
    ),
    upcomingMatches: upcoming,
  };
  return {
    version: 1,
    currentSeason: payload.season,
    previousSeason: payload.season - 1,
    generatedAt: payload.generatedAt,
    matches,
    upcoming,
    payload: mergedPayload,
  };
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
