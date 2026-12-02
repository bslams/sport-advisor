// TheSportsDB integration — free backup source used to fill leagues that the
// higher-priority providers do not cover. Requires THESPORTSDB_KEY
// (defaults to the public test key "123"). Provides fixtures + full-time and
// (where available) half-time scores — enough for all 6 scan metrics.
// Docs: https://www.thesportsdb.com/api.php

import {
  canUseLeagueRanking,
  currentSeason,
  leagueById,
  leagueSeasonInfo,
  type LeagueSeasonInfo,
  leagueNameForPhase,
  leaguePhaseForRound,
  matchBelongsToLeaguePhase,
} from '../../shared/leagues.js';
import { aggregateMetric, outcomeFor } from '../../shared/stats.js';
import {
  H2HMatch,
  CompetitionPhase,
  MatchResult,
  MetricKey,
  METRIC_KEYS,
  NormalizedMatch,
  ScanPayload,
  TeamStatRow,
} from '../../shared/types.js';
import { fetchLeagueOdds } from './oddsApi.js';
import { impliedForTeam } from './apiFootball.js';
import { readTsdbLeagueEvents, writeTsdbLeagueEvents } from './cache.js';
import { fetchWithRateLimit } from './rateLimit.js';

function apiKey(): string {
  return process.env.THESPORTSDB_KEY?.trim() || '123';
}
const base = () => `https://www.thesportsdb.com/api/v1/json/${apiKey()}`;
const DEFAULT_ROUND_REQUESTS_PER_LEAGUE = 8;
const DEFAULT_H2H_ROUND_REQUESTS_PER_LEAGUE = 4;
let providerRequestCount = 0;
let providerRateLimitTripped = false;

/** True once TheSportsDB blocked/rate-limited this process (all later calls are skipped). */
export function theSportsDbRateLimited(): boolean {
  return providerRateLimitTripped;
}

/**
 * Force-history mode (set by `npm run force:history`): every current-season
 * round up to the upcoming round is re-fetched once, even if already stored,
 * and flagged as force-updated so later runs skip it until the flags are reset.
 */
function forceHistoryMode(): boolean {
  return process.env.THESPORTSDB_FORCE_HISTORY === '1';
}

function providerRequestBudget(): number | null {
  const raw = process.env.THESPORTSDB_MAX_REQUESTS?.trim();
  if (!raw) return null;
  const budget = Number(raw);
  return Number.isInteger(budget) && budget > 0 ? budget : null;
}

function configuredPositiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function looksLikeCloudflareChallenge(html: string): boolean {
  const text = html.replace(/\s+/g, ' ').toLowerCase();
  return (
    text.includes('access denied') ||
    text.includes('cloudflare') ||
    text.includes('cf-wrapper') ||
    text.includes('checking your browser') ||
    text.includes('please wait') && text.includes('security check')
  );
}

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);
// Backoff before each retry of a dropped connection (not used for HTTP errors).
const TRANSIENT_RETRY_DELAYS_MS = [1500, 4000];

/** True for network-level failures (socket reset, DNS blip, timeout) worth one more try. */
function isTransientNetworkError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current && depth < 4; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && TRANSIENT_NETWORK_CODES.has(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  // undici wraps socket errors as `TypeError: fetch failed` with the code on `cause`.
  return err instanceof TypeError && err.message === 'fetch failed';
}

async function fetchWithTransientRetry(
  url: string,
  init: RequestInit | undefined,
  startedAt: number,
  budget: number | null,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchWithRateLimit(url, init);
    } catch (err) {
      const delay = TRANSIENT_RETRY_DELAYS_MS[attempt];
      const budgetLeft = budget === null || providerRequestCount < budget;
      if (delay === undefined || !budgetLeft || !isTransientNetworkError(err)) throw err;
      const code =
        (err as { cause?: { code?: string } }).cause?.code ??
        (err as { code?: string }).code ??
        (err as Error).message;
      console.warn(
        `[thesportsdb] transient network error (${code}) for ${url} after ` +
          `${Date.now() - startedAt}ms; retry ${attempt + 1}/${TRANSIENT_RETRY_DELAYS_MS.length} in ${delay}ms`,
      );
      await new Promise((r) => setTimeout(r, delay));
      providerRequestCount += 1;
    }
  }
}

export async function providerRequest(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const startedAt = Date.now();
  const budget = providerRequestBudget();
  if (providerRateLimitTripped) {
    return new Response(null, {
      status: 429,
      statusText: 'Provider cooldown active',
    });
  }
  if (budget !== null && providerRequestCount >= budget) {
    console.warn(
      `[thesportsdb] request budget reached (${budget}); stopping before ${url}`,
    );
    return new Response(null, { status: 429, statusText: 'Request budget reached' });
  }
  providerRequestCount += 1;
  try {
    const response = await fetchWithTransientRetry(url, init, startedAt, budget);
    const contentType = response.headers.get('content-type') ?? '';
    const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml+xml');
    const textPreview = isHtml || contentType === '' ? await response.clone().text() : '';
    if (textPreview && looksLikeCloudflareChallenge(textPreview)) {
      console.warn(
        `[thesportsdb] Cloudflare access challenge detected for ${url}; treating as blocked response`,
      );
      // Same as a 403/429: stop all further TheSportsDB requests in this
      // process (previously every later league still sent a blocked request).
      providerRateLimitTripped = true;
      return new Response(null, {
        status: 403,
        statusText: 'Cloudflare access challenge',
      });
    }
    console.info(
      `[thesportsdb] request ${response.status} ${url} (${Date.now() - startedAt}ms)`,
    );
    if (response.status === 429 || response.status === 403) {
      console.warn(
        '[thesportsdb] rate limited; stopping further requests for this refresh',
      );
      // Do not retry after a provider rate limit. The current refresh keeps
      // cached data and resumes on the next scheduled run.
      providerRateLimitTripped = true;
    }
    return response;
  } catch (err) {
    console.warn(
      `[thesportsdb] request failed ${url} (${Date.now() - startedAt}ms)`,
      err,
    );
    throw err;
  }
}

function v2ApiKey(): string | null {
  const key =
    process.env.THESPORTSDB_V2_KEY?.trim() ||
    (apiKey() !== '123' ? apiKey() : '');
  return key && key !== '123' ? key : null;
}

async function fetchFullLeagueSeason(
  tsdbLeagueId: string,
  seasonString: string,
): Promise<TsdbEvent[] | null> {
  const key = v2ApiKey();
  if (!key) return null;

  const response = await providerRequest(
    `https://www.thesportsdb.com/api/v2/json/schedule/league/${tsdbLeagueId}/${seasonString}`,
    { headers: { 'X-API-KEY': key } },
  );
  if (!response.ok) {
    console.warn(
      `[thesportsdb] full league schedule ${tsdbLeagueId}/${seasonString} → ${response.status}`,
    );
    return null;
  }

  const body = (await response.json()) as
    | { schedule?: TsdbEvent[] | null; events?: TsdbEvent[] | null }
    | TsdbEvent[];
  return Array.isArray(body) ? body : body.schedule ?? body.events ?? null;
}

// API-Football league id → TheSportsDB league id (idLeague from all_leagues.php).
// IDs verified live against the API (Aug 2026).
export const TSDB_LEAGUE_IDS: Record<number, string> = {
  39: '4328', // English Premier League
  40: '4329', // English League Championship
  48: '4570', // English EFL Cup
  45: '4482', // English FA Cup
  140: '4335', // Spanish La Liga
  78: '4331', // German Bundesliga
  61: '4334', // French Ligue 1
  135: '4332', // Italian Serie A
  179: '4330', // Scottish Premiership
  197: '4336', // Greek Super League
  88: '4337', // Dutch Eredivisie
  98: '4633', // Japanese J1 League
  253: '4346', // American Major League Soccer
  772: '5281', // North America Leagues Cup
  188: '4356', // Australian A-League
  169: '4359', // Chinese Super League
  296: '4743', // Thai League 1 (Thai Premier League)
  307: '4668', // Saudi Pro League
  203: '4339', // Turkish Süper Lig
  94: '4344', // Portuguese Primeira Liga
  207: '4675', // Swiss Super League
  103: '4358', // Norwegian Eliteserien
  244: '4636', // Finnish Veikkausliiga
  113: '4347', // Swedish Allsvenskan
  144: '4338', // Belgian Pro League
  262: '4350', // Mexican Liga MX
  71: '4351', // Brazilian Serie A
  128: '4406', // Argentinian Primera División
  2: '4480', // UEFA Champions League
  3: '4481', // UEFA Europa League
  848: '5071', // UEFA Europa Conference League
  // South Korean K League 1 (292): TheSportsDB ID 4689 produces incorrect stats — omitted.
  // AFC Champions League: no reliable TheSportsDB id (stays mock) — omitted.
};

export const TSDB_SUPPORTED_LEAGUE_IDS = Object.keys(TSDB_LEAGUE_IDS).map(Number);

export interface ForceHistoryStatus {
  tsdbLeagueId: string;
  /** All history rounds up to the upcoming round have force flag = 'Y'. */
  complete: boolean;
  /** Rounds whose force flag = 'Y'. */
  forcedRounds: number[];
}

/** Force-history flags of a league for the current season (no provider calls). */
export async function readForceHistoryStatus(
  leagueId: number,
  now: Date = new Date(),
): Promise<ForceHistoryStatus | null> {
  const tsdbLeagueId = TSDB_LEAGUE_IDS[leagueId];
  if (!tsdbLeagueId) return null;
  const entry = await readTsdbLeagueEvents(tsdbLeagueId);
  const expectedKey = `${TSDB_CACHE_SCHEMA}/${leagueSeasonInfo(leagueId, now).key}`;
  const valid =
    entry !== null &&
    typeof entry.forceSeasonKey === 'string' &&
    entry.forceSeasonKey.split(':')[0] === expectedKey;
  const forcedRounds = valid ? [...(entry!.forcedRounds ?? [])].sort((a, b) => a - b) : [];
  return {
    tsdbLeagueId,
    // A stored "complete" goes stale once a new round is played (e.g. the
    // flag was set before round 1 finished), so re-check against the events.
    complete:
      valid &&
      entry!.forceComplete === true &&
      unflaggedFinishedRounds((entry!.events as TsdbEvent[]) ?? [], forcedRounds).length === 0,
    forcedRounds,
  };
}

/** Rounds with at least one finished event whose force flag is still 'N'. */
function unflaggedFinishedRounds(
  events: Iterable<TsdbEvent>,
  forcedRounds: Iterable<number>,
): number[] {
  const flagged = new Set(forcedRounds);
  const rounds = new Set<number>();
  for (const event of events) {
    if (!event || !isFinished(event)) continue;
    const round = Number(event.intRound);
    if (!Number.isInteger(round)) continue;
    // Main rounds 1..MAX_ROUNDS plus UEFA qualifying/play-off round 400.
    if (round !== 400 && (round < 1 || round > MAX_ROUNDS)) continue;
    if (!flagged.has(round)) rounds.add(round);
  }
  return [...rounds].sort((a, b) => a - b);
}

/**
 * Reset force-history flags to 'N' (all leagues, or only `leagueIds`).
 * Cached events are kept; only the flags are cleared. Returns reset leagues.
 */
export async function resetForceHistoryFlags(leagueIds?: readonly number[]): Promise<number[]> {
  const reset: number[] = [];
  for (const [leagueIdStr, tsdbLeagueId] of Object.entries(TSDB_LEAGUE_IDS)) {
    const leagueId = Number(leagueIdStr);
    if (leagueIds && !leagueIds.includes(leagueId)) continue;
    const entry = await readTsdbLeagueEvents(tsdbLeagueId);
    if (!entry) continue;
    if ((entry.forcedRounds?.length ?? 0) === 0 && entry.forceComplete !== true) continue;
    await writeTsdbLeagueEvents(tsdbLeagueId, {
      ...entry,
      forcedRounds: [],
      forceComplete: false,
    });
    reset.push(leagueId);
  }
  return reset;
}

interface TsdbEvent {
  idEvent: string;
  dateEvent: string; // YYYY-MM-DD
  strTimestamp?: string | null; // UTC time, often MM/DD/YYYY HH:mm:ss
  strStatus?: string | null; // "Match Finished" | "Not Started" | ...
  strSeason?: string | null; // e.g. "2026-2027" or "2026" — used to exclude stale prior-season events
  intRound?: string | number | null;
  idHomeTeam: string;
  idAwayTeam: string;
  strHomeTeam: string;
  strAwayTeam: string;
  intHomeScore: string | null;
  intAwayScore: string | null;
  intHomeScoreHT?: string | null;
  intAwayScoreHT?: string | null;
  eventPagePath?: string;
}

/** Bump to force a one-off round-by-round re-backfill of every league cache. */
const TSDB_CACHE_SCHEMA = 'v2';

export { leagueSeasonInfo, type LeagueSeasonInfo };

function isSeasonLabel(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^\d{4}(?:-\d{4})?$/.test(value.trim());
}

/**
 * Argentina's provider season contains multiple tournaments with round
 * numbering restarting at 1. Detect the latest tournament from its newest
 * completed round-1 event instead of assuming a calendar month.
 */
function latestCompetitionStart(
  tsdbLeagueId: string,
  events: TsdbEvent[],
  now: Date,
): string | null {
  if (tsdbLeagueId !== '4406') return null;

  const nowIso = now.toISOString();
  const starts = events
    .filter((event) => {
      const round = Number(event.intRound);
      if (round !== 1) return false;
      const date = eventIso(event);
      return date <= nowIso;
    })
    .map((event) => eventIso(event));

  if (starts.length === 0) return null;

  const sortedStarts = [...new Set(starts)].sort();
  const tournamentGapMs = 21 * 24 * 60 * 60 * 1000;
  let latestCycleStart = sortedStarts[0];
  let previousTime = new Date(sortedStarts[0]).getTime();
  for (const start of sortedStarts.slice(1)) {
    const time = new Date(start).getTime();
    if (time - previousTime > tournamentGapMs) latestCycleStart = start;
    previousTime = time;
  }

  return latestCycleStart;
}

interface TsdbTableRow {
  idTeam?: string | null;
  strTeam?: string | null;
  intRank?: string | number | null;
}

/** Fetches the provider's current league table, when that competition has one. */
async function fetchLeagueTable(
  tsdbLeagueId: string,
  seasonStrs: string[],
  onRateLimited?: () => void,
): Promise<Map<string, number>> {
  for (const seasonValue of seasonStrs) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await providerRequest(
          `${base()}/lookuptable.php?l=${tsdbLeagueId}&s=${seasonValue}`,
        );
        if (res.status === 429 || res.status === 403) {
          onRateLimited?.();
          console.warn(`[thesportsdb] league table rate-limited for ${tsdbLeagueId}; skipping`);
          return new Map();
        }
        if (!res.ok) {
          console.warn(
            `[thesportsdb] league table ${tsdbLeagueId} → ${res.status}`,
          );
          break;
        }

        const body = await res.text();
        if (!body.trim()) {
          console.warn(
            `[thesportsdb] league table ${tsdbLeagueId} (${seasonValue}) returned an empty response`,
          );
          break;
        }

        let json: { table?: TsdbTableRow[] | null };
        try {
          json = JSON.parse(body) as { table?: TsdbTableRow[] | null };
        } catch (err) {
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
            continue;
          }
          console.warn(
            `[thesportsdb] league table ${tsdbLeagueId} returned invalid JSON`,
            err,
          );
          break;
        }

        const ranks = new Map<string, number>();
        for (const row of json.table ?? []) {
          const rank = Number(row.intRank);
          if (!Number.isInteger(rank) || rank <= 0) continue;
          if (row.idTeam) ranks.set(row.idTeam, rank);
          if (row.strTeam) ranks.set(normalizedTeamName(row.strTeam), rank);
        }
        if (ranks.size > 0) return ranks;
        break;
      } catch (err) {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        console.warn(
          `[thesportsdb] league table fetch failed for ${tsdbLeagueId}`,
          err,
        );
      }
    }
  }

  return new Map();
}

// Hard ceiling on rounds fetched per league — a full season is well under this
// for every league we scan, so it only bounds worst-case request count.
const MAX_ROUNDS = 40;
const STANDARD_ROUNDS = Array.from({ length: MAX_ROUNDS }, (_, i) => i + 1);

// TheSportsDB stores UEFA qualifying fixtures in round 400, while the main
// competition rounds use the normal 1-based numbering.
const ROUND_VALUES_BY_LEAGUE: Record<string, number[]> = {
  4480: [400, ...STANDARD_ROUNDS], // UEFA Champions League
  4481: [400, ...STANDARD_ROUNDS], // UEFA Europa League
  5071: [400, ...STANDARD_ROUNDS], // UEFA Europa Conference League
  5281: [0, ...STANDARD_ROUNDS], // North America Leagues Cup
};
const MAX_DAILY_SUPPLEMENT_DAYS = 5;
const DAILY_SUPPLEMENT_DAYS_BY_LEAGUE: Record<string, number> = {
  4480: 5, // UEFA Champions League
  4481: 5, // UEFA Europa League
  5071: 5, // UEFA Europa Conference League
  4668: 5, // Saudi Pro League — round feeds can lag completed scores
  4406: 5, // Argentina Liga Profesional — round feeds can lag completed scores
  5281: 5, // Leagues Cup — round feeds can omit recently completed knockouts
  4350: 5, // Liga MX — scheduled fixtures can be missing from incremental feeds
};
const RECENT_RESULT_RECHECK_DAYS = 2;
const RECENT_ROUNDS_RECHECK_COUNT = 3;
/** Older missing rounds backfilled per league per refresh (THESPORTSDB_GAP_ROUNDS_PER_RUN). */
const DEFAULT_GAP_ROUNDS_PER_RUN = 10;
const SETTLED_STATUS_PATTERN = /postpon|cancel|abandon|award|suspend|walkover/i;
const UNSCORED_EVENT_SETTLED_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
const GAP_ROUND_REQUEST_SPACING_MS = 2100;
/** Force-history rounds fetched per league per run (THESPORTSDB_FORCE_ROUNDS_PER_RUN). */
const DEFAULT_FORCE_ROUNDS_PER_RUN = 40;
const UEFA_SCHEDULE_SLUGS: Record<string, string> = {
  4480: 'uefa-champions-league',
  4481: 'uefa-europa-league',
  5071: 'uefa-europa-conference-league',
};

/**
 * Gather as many events as possible for a league. The free "123" key caps
 * eventsseason at ~15 events TOTAL (league-wide, not per-team) and next/past
 * at ~15 too, so on a busy calendar-year league like MLS (30 teams playing
 * weekly since February) that can leave each team with as little as 1 real
 * match by August — nowhere near enough for a "last 10 matches" stat.
 *
 * `eventsround.php?id=<league>&r=<round>&s=<season>` is NOT subject to that
 * whole-season cap — each call returns that round's full matchday (~13-30
 * events for MLS). We page through the provider's round identifiers (most
 * leagues use 1, 2, 3...; UEFA qualifying uses 400 before the main phase)
 * merging results, until either a round's fixtures are all still in the future
 * (nothing more to backfill) or we hit MAX_ROUNDS as a safety cap. When a
 * cached backfill already exists this normally means only the latest completed
 * round plus the next scheduled round are rechecked, while an incomplete cache
 * resumes from its last successful round. The previous season is fetched and
 * cached separately for head-to-head history, never for current-season stats.
 */
async function fetchSeasonEvents(
  tsdbLeagueId: string,
  seasonInfo: LeagueSeasonInfo,
  now: Date,
  skipPreviousSeason: boolean,
): Promise<{
  events: TsdbEvent[];
  rateLimited: boolean;
  currentSeasonStrs: string[];
  backfillPending: boolean;
}> {
  let rateLimited = false;
  const byId = new Map<string, TsdbEvent>();
  const h2hById = new Map<string, TsdbEvent>();
  const nowIso = now.toISOString();
  const upcomingWindowEnd = new Date(now);
  upcomingWindowEnd.setUTCDate(upcomingWindowEnd.getUTCDate() + 7);
  const upcomingWindowEndIso = upcomingWindowEnd.toISOString();
  const backfillWindowEnd = new Date(now);
  backfillWindowEnd.setUTCDate(backfillWindowEnd.getUTCDate() + 30);
  const backfillWindowEndIso = backfillWindowEnd.toISOString();

  // Provider season labels accepted as "current season" for this league.
  // Mutable: upcoming fixtures may reveal a label we did not anticipate.
  const currentSeasonStrs = [...seasonInfo.current];
  const isCurrentSeasonEvent = (event: TsdbEvent): boolean => {
    if (event.strSeason) return currentSeasonStrs.includes(event.strSeason);
    try {
      return eventIso(event) >= seasonInfo.startIso;
    } catch {
      return false;
    }
  };

  const addTo = (
    target: Map<string, TsdbEvent>,
    events: TsdbEvent[] | null | undefined,
    seasonStr?: string,
    accept?: (event: TsdbEvent) => boolean,
  ) => {
    for (const e of events ?? []) {
      if (!e?.idEvent) continue;
      const event =
        seasonStr && !e.strSeason ? { ...e, strSeason: seasonStr } : e;
      // Non season-scoped feeds (eventspastleague, eventsnextleague, eventsday)
      // can return prior-season events; keep them out of current-season data
      // so they neither inflate stats nor confuse round resume detection.
      if (accept && !accept(event)) continue;
      const existing = target.get(event.idEvent);
      target.set(
        event.idEvent,
        existing ? mergeTsdbEvents(existing, event) : event,
      );
    }
  };
  const add = (events: TsdbEvent[] | null | undefined, seasonStr?: string) =>
    addTo(byId, events, seasonStr, isCurrentSeasonEvent);
  const addH2h = (
    events: TsdbEvent[] | null | undefined,
    seasonStr?: string,
  ) => addTo(h2hById, events, seasonStr);

  const cached = await readTsdbLeagueEvents(tsdbLeagueId);
  const expectedSeasonKey = `${TSDB_CACHE_SCHEMA}/${seasonInfo.key}`;
  const cachedSeasonKey = cached ? (cached.seasonKey ?? cached.seasonStr ?? '') : '';
  // Argentina appends ":<tournament start>" to the key; compare the base only.
  // (The previous check always evaluated to true, so a cache from another
  // season or with skipped rounds was never rebuilt.)
  const cacheMatchesSeason =
    cached !== null && cachedSeasonKey.split(':')[0] === expectedSeasonKey;
  if (cached && !cacheMatchesSeason) {
    console.info(
      `[thesportsdb] cache for ${tsdbLeagueId} is "${cachedSeasonKey}", expected "${expectedSeasonKey}"; ` +
        're-walking all rounds of the current season',
    );
  }
  const reuseCachedFinishedEvents = () => {
    // Scheduled events are a short-lived provider snapshot, not historical
    // data. Reusing them from the long-term cache can resurrect a fixture that
    // TheSportsDB has since cancelled or corrected. The normalized cache keeps
    // the last known schedule when a refresh is rate-limited. Finished events
    // from an outdated cache are still reused when they belong to the current
    // season (filtered by `add`), but round progress is reset so any rounds
    // missing from that cache get backfilled.
    if (!cached) return;
    add(
      ((cached.events as TsdbEvent[]) ?? []).filter((event) => isFinished(event)),
    );
  };
  reuseCachedFinishedEvents();

  const previousSeasonCandidates = seasonInfo.previous;
  const cachedH2hSeasonStr = cached?.h2hSeasonStr;
  const h2hCacheMatchesSeason =
    cachedH2hSeasonStr !== undefined &&
    previousSeasonCandidates.includes(cachedH2hSeasonStr);
  if (h2hCacheMatchesSeason) {
    addH2h(cached?.h2hEvents as TsdbEvent[], cachedH2hSeasonStr);
  }

  const getEvents = async (
    url: string,
  ): Promise<{ events: TsdbEvent[] | null; limited: boolean; failed?: boolean }> => {
    try {
      const res = await providerRequest(url);
      if (res.status === 429 || res.status === 403) {
        rateLimited = true;
        console.warn(
          `[thesportsdb] rate limited (${res.status}); skipping target league request: ${url}`,
        );
        return { events: null, limited: true };
      }
      if (!res.ok) return { events: null, limited: false, failed: true };
      const json = (await res.json()) as { events?: TsdbEvent[] | null };
      return { events: json.events ?? null, limited: false };
    } catch (err) {
      console.warn(`[thesportsdb] fetch failed ${url}`, err);
      return { events: null, limited: false, failed: true };
    }
  };

  const getHtml = async (url: string): Promise<string | null> => {
    try {
      const res = await providerRequest(url);
      if (res.status === 429 || res.status === 403) {
        rateLimited = true;
        console.warn(
          `[thesportsdb] schedule page rate limited (${res.status}); skipping target league request: ${url}`,
        );
        return null;
      }
      if (!res.ok) return null;
      return await res.text();
    } catch (err) {
      console.warn(`[thesportsdb] schedule page fetch failed ${url}`, err);
      return null;
    }
  };

  let lastRoundFetched = cacheMatchesSeason ? (cached!.lastRoundFetched ?? 0) : 0;
  let consecutiveEmpty = 0;
  let consecutiveLimited = 0;
  let h2hSeasonStr = h2hCacheMatchesSeason ? cachedH2hSeasonStr : undefined;
  let h2hLastRoundFetched = h2hCacheMatchesSeason
    ? (cached?.h2hLastRoundFetched ?? 0)
    : 0;
  let h2hComplete = h2hCacheMatchesSeason && cached?.h2hComplete === true;
  let h2hRateLimited = false;
  // Argentina restarts round numbers per tournament, so round ids are ambiguous.
  const roundTrackingEnabled = tsdbLeagueId !== '4406';
  const completedRounds = new Set<number>(
    cacheMatchesSeason && roundTrackingEnabled ? (cached!.completedRounds ?? []) : [],
  );
  const completedRoundsList = () => [...completedRounds].sort((a, b) => a - b);
  // Force-history flags ('Y' = round in forcedRounds). Only valid for the
  // season/tournament key they were recorded under.
  const forceMode = forceHistoryMode();
  const forceFlagsValid =
    cacheMatchesSeason &&
    typeof cached!.forceSeasonKey === 'string' &&
    cached!.forceSeasonKey === cached!.seasonKey;
  const forcedRounds = new Set<number>(forceFlagsValid ? (cached!.forcedRounds ?? []) : []);
  let forceComplete = forceFlagsValid && cached!.forceComplete === true;
  let forceSeasonKey: string | undefined = forceFlagsValid ? cached!.forceSeasonKey : undefined;

  // Serialized snapshot of the last cache entry known to be stored. Writing an
  // identical entry again only costs a Redis SET of this league's events, so
  // unchanged progress checkpoints are skipped.
  let lastPersistedSnapshot: string | null = cached
    ? JSON.stringify({
        seasonStr: cached.seasonStr,
        seasonKey: cached.seasonKey,
        lastRoundFetched: cached.lastRoundFetched,
        completedRounds: cached.completedRounds ?? [],
        forcedRounds: cached.forcedRounds ?? [],
        forceComplete: cached.forceComplete ?? false,
        forceSeasonKey: cached.forceSeasonKey,
        events: cached.events,
        h2hSeasonStr: cached.h2hSeasonStr,
        h2hLastRoundFetched: cached.h2hLastRoundFetched,
        h2hComplete: cached.h2hComplete,
        h2hEvents: cached.h2hEvents,
      })
    : null;

  const persistProgress = async () => {
    const canonicalEvents = dedupeTsdbEvents(canonicalizeTeamIds([
      ...byId.values(),
      ...h2hById.values(),
    ]));
    const currentEventIds = new Set(byId.keys());
    const h2hEventIds = new Set(h2hById.keys());
    const seasonStart = latestCompetitionStart(
      tsdbLeagueId,
      [...byId.values()],
      now,
    );
    const detectedSeasonKey =
      tsdbLeagueId === '4406' && seasonStart
        ? `${expectedSeasonKey}:${seasonStart.slice(0, 10)}`
        : expectedSeasonKey;
    const currentEvents = canonicalEvents.filter(
      (event) =>
        currentEventIds.has(event.idEvent) &&
        (seasonStart === null || eventIso(event) >= seasonStart),
    );
    const h2hEvents = canonicalEvents.filter((event) =>
      h2hEventIds.has(event.idEvent),
    );
    // A new season/tournament key invalidates earlier force flags.
    if (forceSeasonKey !== undefined && forceSeasonKey !== detectedSeasonKey) {
      forcedRounds.clear();
      forceComplete = false;
    }
    forceSeasonKey = detectedSeasonKey;
    const entry = {
      seasonStr,
      seasonKey: detectedSeasonKey,
      lastRoundFetched: Math.max(
        lastRoundFetched,
        cacheMatchesSeason ? cached!.lastRoundFetched : 0,
      ),
      completedRounds: completedRoundsList(),
      forcedRounds: [...forcedRounds].sort((a, b) => a - b),
      forceComplete,
      forceSeasonKey,
      events: currentEvents,
      h2hSeasonStr,
      h2hLastRoundFetched,
      h2hComplete,
      h2hEvents,
    };
    const snapshot = JSON.stringify(entry);
    if (snapshot === lastPersistedSnapshot) return;
    await writeTsdbLeagueEvents(tsdbLeagueId, entry);
    lastPersistedSnapshot = snapshot;
  };
  const addAndPersist = async (
    events: TsdbEvent[] | null | undefined,
    seasonStrValue?: string,
  ) => {
    add(events, seasonStrValue);
    await persistProgress();
  };
  const addH2hAndPersist = async (
    events: TsdbEvent[] | null | undefined,
    seasonStrValue?: string,
  ) => {
    addH2h(events, seasonStrValue);
    await persistProgress();
  };

  let seasonStr =
    cacheMatchesSeason && currentSeasonStrs.includes(cached!.seasonStr)
      ? cached!.seasonStr
      : currentSeasonStrs[0];
  let fullSeasonScheduleLoaded = false;
  if (!cacheMatchesSeason) {
    if (v2ApiKey()) {
      for (const s of seasonInfo.current) {
        const events = await fetchFullLeagueSeason(tsdbLeagueId, s);
        if (events && events.length > 0) {
          add(events, s);
          seasonStr = s;
          fullSeasonScheduleLoaded = true;
          console.info(
            `[thesportsdb] full league schedule ${tsdbLeagueId}/${s}: ` +
              `${events.length} events (V2 bootstrap)`,
          );
          break;
        }
      }
    }
  }

  // Upcoming fixtures are by definition current-season, so fetch them first
  // and use their season label as a safety net when the provider labels the
  // season differently from what we expect (e.g. a league changing format).
  const next = await getEvents(`${base()}/eventsnextleague.php?id=${tsdbLeagueId}`);
  const nextSeasonLabels = (next.events ?? [])
    .map((event) => event?.strSeason?.trim())
    .filter(isSeasonLabel);
  if (
    nextSeasonLabels.length > 0 &&
    !nextSeasonLabels.some((label) => currentSeasonStrs.includes(label))
  ) {
    const counts = new Map<string, number>();
    for (const label of nextSeasonLabels) {
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const detected = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    console.warn(
      `[thesportsdb] league ${tsdbLeagueId}: upcoming fixtures use season "${detected}" ` +
        `(expected ${currentSeasonStrs.join(' / ')}); treating it as the current season`,
    );
    currentSeasonStrs.unshift(detected);
    seasonStr = detected;
    reuseCachedFinishedEvents();
  }
  await addAndPersist(next.events);

  // Quiet period: the provider confirms the league's next fixture is beyond
  // the 7-day scan window (international break, winter break, off-season).
  // Nothing fetched below can then produce a scan row, and the recent rounds
  // stay inside the backfill window, so they are fetched on a later refresh
  // once fixtures approach. Only applied to standard leagues whose next feed
  // is reliable: daily-supplemented leagues (feeds known to miss fixtures),
  // UEFA leagues and cache bootstraps keep the full flow.
  const nextUpcomingIsos = (next.events ?? [])
    .filter(
      (event) => event?.idEvent && !isFinished(event) && isCurrentSeasonEvent(event),
    )
    .map((event) => {
      try {
        return eventIso(event);
      } catch {
        return null;
      }
    })
    .filter((iso): iso is string => iso !== null && iso >= nowIso)
    .sort();
  const quietPeriod =
    cacheMatchesSeason &&
    !next.limited &&
    nextUpcomingIsos.length > 0 &&
    nextUpcomingIsos[0] > upcomingWindowEndIso &&
    DAILY_SUPPLEMENT_DAYS_BY_LEAGUE[tsdbLeagueId] === undefined &&
    !UEFA_SCHEDULE_SLUGS[tsdbLeagueId] &&
    !ROUND_VALUES_BY_LEAGUE[tsdbLeagueId];
  if (quietPeriod) {
    console.info(
      `[thesportsdb] league ${tsdbLeagueId}: next fixture ${nextUpcomingIsos[0]} is outside the 7-day window; ` +
        'skipping round requests this refresh',
    );
  }

  // Once TheSportsDB blocks this league's first request (Cloudflare / 429),
  // every further request in the run fails the same way. Skip them; cached
  // events are still used and the league stays incomplete for a retry.
  if (rateLimited) {
    console.warn(
      `[thesportsdb] league ${tsdbLeagueId}: provider is blocking requests; ` +
        'skipping the remaining requests for this league (cached data kept, retry next refresh)',
    );
  }
  const past = quietPeriod || rateLimited
    ? { events: null, limited: false }
    : await getEvents(`${base()}/eventspastleague.php?id=${tsdbLeagueId}`);
  await addAndPersist(past.events);

  // Some free feeds need day-level supplementation because the round endpoint
  // can lag recently completed scores. Fill the recent and upcoming window by
  // day for the configured leagues.
  const configuredDailySupplementDays = DAILY_SUPPLEMENT_DAYS_BY_LEAGUE[tsdbLeagueId];
  // Use a wider window only while bootstrapping a league cache. Once the
  // historical event cache exists, refresh only the recent window because
  // completed older fixtures are already retained locally.
  const dailySupplementDays =
    configuredDailySupplementDays === undefined
      ? undefined
      : cacheMatchesSeason
        ? RECENT_RESULT_RECHECK_DAYS
        : tsdbLeagueId === '5281'
          ? Math.max(configuredDailySupplementDays, 40)
          : configuredDailySupplementDays;
  if (apiKey() === '123' && dailySupplementDays !== undefined && !rateLimited) {
    const recentSupplementDays = Math.max(
      0,
      Math.min(dailySupplementDays, MAX_DAILY_SUPPLEMENT_DAYS),
    );
    if (recentSupplementDays > 0) {
      const startDay = new Date(now);
      startDay.setUTCHours(0, 0, 0, 0);
      const endDay = new Date(startDay);
      endDay.setUTCDate(endDay.getUTCDate() - (recentSupplementDays - 1));

      for (const day = new Date(startDay); day >= endDay; day.setUTCDate(day.getUTCDate() - 1)) {
        await new Promise((r) => setTimeout(r, 1200));
        const date = day.toISOString().slice(0, 10);
        const result = await getEvents(
          `${base()}/eventsday.php?d=${date}&l=${tsdbLeagueId}`,
        );
        await addAndPersist(result.events);
        if (result.limited) {
          console.warn(
            `[thesportsdb] stopping daily supplementation for ${tsdbLeagueId} after rate limiting`,
          );
          break;
        }
      }
    }
  }

  const scheduleSlug = UEFA_SCHEDULE_SLUGS[tsdbLeagueId];
  if (scheduleSlug && !rateLimited) {
    const scheduleUrl =
      `https://www.thesportsdb.com/season/${tsdbLeagueId}-${scheduleSlug}/` +
      `${seasonInfo.key}&r=400`;
    const scheduleHtml = await getHtml(scheduleUrl);
    if (scheduleHtml) {
      const scheduleEvents = parseUefaScheduleEvents(scheduleHtml, seasonInfo.startYear);
      const resolvedEvents = resolveScheduleTeamIds(
        scheduleEvents,
        byId.values(),
        tsdbLeagueId,
      );
      const completedScheduleEvents = resolvedEvents.filter(isFinished);
      await addAndPersist(completedScheduleEvents);
      const firstUpcomingDate = now.toISOString().slice(0, 10);
      const lastUpcoming = new Date(now);
      lastUpcoming.setUTCDate(lastUpcoming.getUTCDate() + 7);
      const lastUpcomingDate = lastUpcoming.toISOString().slice(0, 10);
      const upcomingScheduleEvents = resolvedEvents.filter(
        (event) =>
          !isFinished(event) &&
          event.dateEvent >= firstUpcomingDate &&
          event.dateEvent <= lastUpcomingDate,
      );
      await addAndPersist(upcomingScheduleEvents);
    }
  }

  const isUefaRoundLeague = Boolean(ROUND_VALUES_BY_LEAGUE[tsdbLeagueId]);
  const roundValues = isUefaRoundLeague
    ? STANDARD_ROUNDS
    : ROUND_VALUES_BY_LEAGUE[tsdbLeagueId] ?? STANDARD_ROUNDS;

  // A round counts as stored only when ALL of its matches are finished and
  // stored. Non-round feeds (eventspastleague / eventsday) often contribute a
  // single match of a later round, which must not hide the rest of that round.
  const finishedPerRound = new Map<number, number>();
  for (const event of byId.values()) {
    if (!isFinished(event)) continue;
    const round = Number(event.intRound);
    if (!Number.isInteger(round) || round < 1 || round > MAX_ROUNDS) continue;
    finishedPerRound.set(round, (finishedPerRound.get(round) ?? 0) + 1);
  }
  // Typical round size = the most common finished-match count per round
  // (ties → larger), considering only counts of at least half the largest
  // round. Using the plain maximum let one oversized round (rescheduled
  // fixtures folded into it, e.g. 21 vs 15 in MLS) make every normal round
  // look incomplete; the half-max floor stops sparse 1-match rounds from
  // non-round feeds being mistaken for complete rounds.
  const maxRoundCount = Math.max(0, ...finishedPerRound.values());
  const roundSizeFrequency = new Map<number, number>();
  for (const count of finishedPerRound.values()) {
    if (count * 2 < maxRoundCount) continue;
    roundSizeFrequency.set(count, (roundSizeFrequency.get(count) ?? 0) + 1);
  }
  const fullRoundSize = [...roundSizeFrequency.entries()].reduce(
    (best, [size, freq]) =>
      freq > best.freq || (freq === best.freq && size > best.size) ? { size, freq } : best,
    { size: 0, freq: 0 },
  ).size;
  // A round is stored when it was fetched earlier with every match settled
  // (persisted in Redis as `completedRounds`), or when the cache already holds
  // a full round's worth of finished matches (caches written before
  // `completedRounds` existed). Argentina restarts round numbers per
  // tournament, so neither signal is reliable there.
  const isRoundFullyStored = (round: number): boolean =>
    roundTrackingEnabled &&
    (completedRounds.has(round) ||
      (fullRoundSize > 0 && (finishedPerRound.get(round) ?? 0) >= fullRoundSize));
  const upcomingRounds = [...byId.values()]
    .filter((event) => !isFinished(event) && event.intRound !== null)
    .filter((event) => {
      const iso = eventIso(event);
      return iso >= nowIso && iso <= backfillWindowEndIso;
    })
    .map((event) => Number(event.intRound))
    .filter((round) => Number.isInteger(round) && round > 0);
  const nextKnownRound = upcomingRounds.length > 0 ? Math.min(...upcomingRounds) : undefined;
  // Rounds with fixtures inside the 7-day scan window. A single rescheduled
  // match from an old round (e.g. MLS round 23 replayed in October) must not
  // pin the window to that old round, so the current matchweek is the HIGHEST
  // round playing this week.
  const roundsThisWeek = [...byId.values()]
    .filter((event) => !isFinished(event) && event.intRound !== null)
    .filter((event) => {
      const iso = eventIso(event);
      return iso >= nowIso && iso <= upcomingWindowEndIso;
    })
    .map((event) => Number(event.intRound))
    .filter((round) => Number.isInteger(round) && round > 0 && round <= MAX_ROUNDS);
  const latestCompletedRound = Math.max(
    0,
    ...[...byId.values()]
      .filter(isFinished)
      .map((event) => Number(event.intRound))
      .filter((round) => Number.isInteger(round) && round > 0 && round <= MAX_ROUNDS),
  );
  const upcomingRoundIndex =
    nextKnownRound !== undefined
      ? roundValues.findIndex((round) => round >= nextKnownRound)
      : -1;

  // Round plan per refresh:
  //  1. Recent window: the current matchweek plus the N rounds before it
  //     (default 3, THESPORTSDB_BACKFILL_ROUNDS) - keeps latest results fresh.
  //  2. Older gaps: any earlier round of the current season not yet stored,
  //     oldest first, up to THESPORTSDB_GAP_ROUNDS_PER_RUN (default 10) per
  //     refresh. Remaining gaps mark the league incomplete for today, so the
  //     next run continues from the next missing round.
  // Rounds already stored in Redis are never requested again.
  const backfillRounds = configuredPositiveInt(
    'THESPORTSDB_BACKFILL_ROUNDS',
    RECENT_ROUNDS_RECHECK_COUNT,
  );
  const gapRoundsPerRun = configuredPositiveInt(
    'THESPORTSDB_GAP_ROUNDS_PER_RUN',
    DEFAULT_GAP_ROUNDS_PER_RUN,
  );
  // Post-season: upcoming fixtures exist but none is a regular round (e.g. Liga
  // MX Liguilla uses round 150). Those must not push the window to round 40 and
  // flag non-existent rounds 18-36 as missing; the regular season ended at the
  // latest played round.
  const onlyPostSeasonUpcoming =
    nextKnownRound !== undefined &&
    latestCompletedRound > 0 &&
    upcomingRounds.every((round) => round > MAX_ROUNDS);
  const currentMatchweek =
    roundsThisWeek.length > 0
      ? Math.max(...roundsThisWeek)
      : onlyPostSeasonUpcoming
        ? latestCompletedRound
        : nextKnownRound ?? latestCompletedRound + 1;
  const windowEndRound = Math.min(
    MAX_ROUNDS,
    Math.max(currentMatchweek, latestCompletedRound),
  );
  const windowStartRound = Math.max(1, windowEndRound - backfillRounds);
  const roundPlanningEnabled = !fullSeasonScheduleLoaded && !quietPeriod && !rateLimited;
  const windowRounds = roundPlanningEnabled
    ? roundValues.filter(
        (round) =>
          round >= windowStartRound &&
          round <= windowEndRound &&
          !isRoundFullyStored(round),
      )
    : [];
  // Gap backfill only for plain 1..N round leagues with reliable round ids.
  const gapBackfillEnabled =
    roundPlanningEnabled && roundTrackingEnabled && !ROUND_VALUES_BY_LEAGUE[tsdbLeagueId];
  const missingGapRounds = gapBackfillEnabled
    ? roundValues.filter((round) => round < windowStartRound && !isRoundFullyStored(round))
    : [];
  const gapRounds = missingGapRounds.slice(0, gapRoundsPerRun);
  // Force history: every round up to the current matchweek whose force flag
  // is still 'N', oldest first, regardless of what is already stored.
  const forceRoundsPerRun = configuredPositiveInt(
    'THESPORTSDB_FORCE_ROUNDS_PER_RUN',
    DEFAULT_FORCE_ROUNDS_PER_RUN,
  );
  const forceTargetRounds =
    forceMode && !fullSeasonScheduleLoaded && !rateLimited
      ? roundValues.filter((round) => round <= windowEndRound && !forcedRounds.has(round))
      : [];
  const forceRounds = forceTargetRounds.slice(0, forceRoundsPerRun);
  const forceRoundSet = new Set(forceRounds);
  const isForceRound = (round: number) => forceRoundSet.has(round);
  const plannedRounds = forceMode
    ? [...new Set([...forceRounds, ...windowRounds, ...gapRounds])].sort((a, b) => a - b)
    : [...windowRounds, ...gapRounds];
  if (forceMode) {
    console.info(
      `[thesportsdb] force history ${tsdbLeagueId}: rounds 1-${windowEndRound}; ` +
        `flag Y: ${forcedRounds.size > 0 ? [...forcedRounds].sort((a, b) => a - b).join(', ') : 'none'}; ` +
        `flag N: ${forceTargetRounds.length > 0 ? forceTargetRounds.join(', ') : 'none'}; ` +
        `fetching ${forceRounds.length > 0 ? forceRounds.join(', ') : 'none'}`,
    );
  }
  console.info(
    `[thesportsdb] backfill plan ${tsdbLeagueId}: latest round seen ${latestCompletedRound}` +
      (latestCompletedRound > 0
        ? ` (${finishedPerRound.get(latestCompletedRound) ?? 0}/${fullRoundSize} matches stored)`
        : '') +
      `; current matchweek ${currentMatchweek}; window ${windowStartRound}-${windowEndRound}; ` +
      `missing older rounds ${missingGapRounds.length > 0 ? missingGapRounds.join(', ') : 'none'}; ` +
      (plannedRounds.length > 0
        ? `fetching rounds ${plannedRounds.join(', ')}`
        : 'all rounds already stored'),
  );

  const fetchedRoundsThisRun = new Set<number>();

  const MAX_CONSECUTIVE_LIMITED = 3;
  const hasStartedMainRound = [...byId.values()].some((event) => {
    const round = Number(event.intRound);
    return Number.isInteger(round) && round >= 1 && round <= MAX_ROUNDS;
  });

  if (isUefaRoundLeague) {
    if (hasStartedMainRound) {
      console.info(
        `[thesportsdb] skipping qualification round 400 for ${tsdbLeagueId}; main rounds already started`,
      );
    } else {
      const qualificationRound = 400;
      let qualificationLimited = false;
      for (const candidate of [
        seasonStr,
        ...currentSeasonStrs.filter((value) => value !== seasonStr),
      ]) {
        const result = await getEvents(
          `${base()}/eventsround.php?id=${tsdbLeagueId}&r=${qualificationRound}&s=${candidate}`,
        );
        if (result.limited) {
          qualificationLimited = true;
          continue;
        }
        if (result.events && result.events.length > 0) {
          seasonStr = candidate;
          await addAndPersist(result.events, candidate);
          break;
        }
      }
      if (qualificationLimited) {
        console.warn(
          `[thesportsdb] qualification round 400 rate-limited for ${tsdbLeagueId}`,
        );
      }
    }
  }

  const nowMs = now.getTime();
  let roundsLeftUnfetched = 0;
  // Rounds the provider answered this run (events or a confirmed empty round).
  const answeredRoundsThisRun = new Set<number>();
  for (let planIndex = 0; planIndex < plannedRounds.length; planIndex++) {
    const round = plannedRounds[planIndex];
    if (consecutiveLimited >= MAX_CONSECUTIVE_LIMITED) {
      roundsLeftUnfetched = plannedRounds.length - planIndex;
      break;
    }
    // Two empty rounds past the latest played round = end of the published
    // schedule; skip the remaining future rounds (older gaps still proceed).
    if (round > latestCompletedRound && consecutiveEmpty >= 2) {
      answeredRoundsThisRun.add(round); // beyond the published schedule
      continue;
    }
    if (isRoundFullyStored(round) && !isForceRound(round)) continue;
    // Older-gap / forced rounds are bulk backfill: pace them at the free key's
    // ~30 requests/minute so a long backfill does not trip Cloudflare.
    await new Promise((r) =>
      setTimeout(
        r,
        forceMode || planIndex >= windowRounds.length ? GAP_ROUND_REQUEST_SPACING_MS : 1200,
      ),
    );
    let events: TsdbEvent[] | null = null;
    let limited = false;
    let failed = false;
    const seasonStrCandidates = [
      seasonStr,
      ...currentSeasonStrs.filter((candidate) => candidate !== seasonStr),
    ];
    for (const candidate of seasonStrCandidates) {
      const result = await getEvents(
        `${base()}/eventsround.php?id=${tsdbLeagueId}&r=${round}&s=${candidate}`,
      );
      if (result.limited) {
        limited = true;
        break;
      }
      if (result.failed) failed = true;
      if (result.events && result.events.length > 0) {
        events = result.events;
        seasonStr = candidate;
        break;
      }
    }
    if (limited) {
      consecutiveLimited++;
      await persistProgress();
      // Rate limited: stop here; this round and the rest resume next refresh.
      roundsLeftUnfetched = plannedRounds.length - planIndex;
      break;
    }

    consecutiveLimited = 0;
    if (!failed || (events && events.length > 0)) answeredRoundsThisRun.add(round);
    if (!events || events.length === 0) {
      if (round > latestCompletedRound) {
        consecutiveEmpty++;
      } else if (!failed) {
        // The provider confirmed this past round has no events (e.g. a
        // skipped round number); remember it so it is not requested again.
        if (roundTrackingEnabled) completedRounds.add(round);
        if (isForceRound(round)) forcedRounds.add(round);
        await persistProgress();
      }
      continue;
    }
    consecutiveEmpty = 0;
    fetchedRoundsThisRun.add(round);
    // Store the round's events. (Previously the fetched round was discarded,
    // so season history only ever contained the ~15 events returned by
    // eventspastleague and most teams never reached the qualifying sample.)
    add(events, seasonStr);
    const roundEvents = events.filter((event) => event?.idEvent);
    const roundSettled =
      roundEvents.length > 0 && roundEvents.every((event) => isSettledEvent(event, nowMs));
    if (roundTrackingEnabled && roundSettled) completedRounds.add(round);
    // Force flag = 'Y' only once the round is fully history (all settled);
    // an in-progress round stays 'N' and is re-forced on a later run.
    if (isForceRound(round) && roundSettled) forcedRounds.add(round);
    lastRoundFetched = Math.max(lastRoundFetched, round);
    await persistProgress();
  }
  // Older gaps beyond this run's budget (or cut short by rate limiting) keep
  // the league "incomplete" so the next refresh continues the backfill.
  // Only rounds NOT requested this run count: a fetched round that is merely
  // waiting for a rescheduled match must not force same-day retries.
  // Rounds the provider answered this run (including ones skipped as beyond
  // the published schedule) are not pending either; otherwise an empty gap
  // round re-flags the league incomplete on every refresh.
  const unfetchedGapRounds = missingGapRounds.filter(
    (round) =>
      !fetchedRoundsThisRun.has(round) &&
      !answeredRoundsThisRun.has(round) &&
      !isRoundFullyStored(round),
  );
  // Force history is complete when every target round is flagged 'Y' or was
  // answered this run (in-progress / not-yet-played rounds are not history).
  const forcePendingRounds = forceTargetRounds.filter(
    (round) => !forcedRounds.has(round) && !answeredRoundsThisRun.has(round),
  );
  // Finished rounds never flagged 'Y' (e.g. played after an earlier run marked
  // the league complete) keep force history pending.
  const unflaggedPlayedRounds =
    forceMode && !fullSeasonScheduleLoaded
      ? unflaggedFinishedRounds(byId.values(), forcedRounds).filter(
          (round) => !answeredRoundsThisRun.has(round),
        )
      : [];
  const forcePending =
    forceMode &&
    (rateLimited ||
      roundsLeftUnfetched > 0 ||
      forcePendingRounds.length > 0 ||
      unflaggedPlayedRounds.length > 0);
  if (forceMode) {
    forceComplete = !forcePending;
    console.info(
      `[thesportsdb] force history ${tsdbLeagueId}: ` +
        (forceComplete
          ? 'all history rounds force-updated (flag Y)'
          : `still pending (flag N): ${forcePendingRounds.length > 0 ? forcePendingRounds.join(', ') : '(retry after rate limit)'}`),
    );
  }
  const backfillPending =
    unfetchedGapRounds.length > 0 || roundsLeftUnfetched > 0 || forcePending;
  if (backfillPending) {
    const stillMissing = unfetchedGapRounds;
    console.info(
      `[thesportsdb] league ${tsdbLeagueId}: older rounds still missing ` +
        `${stillMissing.length > 0 ? stillMissing.join(', ') : '(retry pending)'}; ` +
        'continuing on the next refresh',
    );
  }

  if (
    !quietPeriod &&
    // Once the provider has blocked this run, further calls only fail too.
    !rateLimited &&
    upcomingRoundIndex >= 0 &&
    upcomingRoundIndex < roundValues.length &&
    !fetchedRoundsThisRun.has(roundValues[upcomingRoundIndex])
  ) {
    const upcomingRound = roundValues[upcomingRoundIndex];
    const candidates = [
      seasonStr,
      ...currentSeasonStrs.filter((candidate) => candidate !== seasonStr),
    ];
    for (const candidate of candidates) {
      const result = await getEvents(
        `${base()}/eventsround.php?id=${tsdbLeagueId}&r=${upcomingRound}&s=${candidate}`,
      );
      if (result.limited) break;
      if (result.events && result.events.length > 0) {
        seasonStr = candidate;
        await addAndPersist(result.events, candidate);
        break;
      }
    }
  }

  if (consecutiveLimited >= MAX_CONSECUTIVE_LIMITED) {
    console.warn(
      `[thesportsdb] league ${tsdbLeagueId}: giving up on round pagination after ${MAX_CONSECUTIVE_LIMITED} consecutive rate-limited rounds (resuming next refresh)`,
    );
  }

  const h2hWindowEnd = new Date(now);
  h2hWindowEnd.setUTCDate(h2hWindowEnd.getUTCDate() + 7);
  const hasUpcomingFixture = [...byId.values()].some((event) => {
    if (isFinished(event)) return false;
    const iso = eventIso(event);
    return iso >= nowIso && iso <= h2hWindowEnd.toISOString();
  });

  if (hasStartedMainRound) {
    console.info(
      `[thesportsdb] skipping previous-season H2H lookup for ${tsdbLeagueId}; main rounds already started`,
    );
  } else if (hasUpcomingFixture && !h2hComplete && !skipPreviousSeason && !rateLimited) {
    if (!h2hSeasonStr) {
      for (const previousSeason of previousSeasonCandidates) {
        const result = await getEvents(
          `${base()}/eventsseason.php?id=${tsdbLeagueId}&s=${previousSeason}`,
        );
        if (result.limited) {
          h2hRateLimited = true;
          break;
        }
        if (result.events && result.events.length > 0) {
          h2hSeasonStr = previousSeason;
          await addH2hAndPersist(result.events, previousSeason);
          break;
        }
      }
    }

    if (h2hSeasonStr && !h2hRateLimited) {
      const h2hRoundValues =
        ROUND_VALUES_BY_LEAGUE[tsdbLeagueId] ?? STANDARD_ROUNDS;
      const cachedH2hRoundIndex = h2hCacheMatchesSeason
        ? h2hRoundValues.indexOf(cached?.h2hLastRoundFetched ?? 0)
        : -1;
      let h2hRoundIndex =
        cachedH2hRoundIndex >= 0 ? cachedH2hRoundIndex + 1 : 0;
      const h2hRunLimit = configuredPositiveInt(
        'THESPORTSDB_H2H_ROUND_REQUESTS_PER_LEAGUE',
        DEFAULT_H2H_ROUND_REQUESTS_PER_LEAGUE,
      );
      const h2hRunStopIndex = Math.min(
        h2hRoundValues.length,
        h2hRoundIndex + h2hRunLimit,
      );
      let h2hConsecutiveEmpty = 0;
      let h2hConsecutiveLimited = 0;

      while (
        h2hRoundIndex < h2hRunStopIndex &&
        h2hConsecutiveEmpty < 2 &&
        h2hConsecutiveLimited < MAX_CONSECUTIVE_LIMITED
      ) {
        await new Promise((r) => setTimeout(r, 1200));
        const h2hRound = h2hRoundValues[h2hRoundIndex];
        const h2hSeasonStrCandidates = [
          h2hSeasonStr,
          ...previousSeasonCandidates.filter(
            (candidate) => candidate !== h2hSeasonStr,
          ),
        ];
        let h2hEvents: TsdbEvent[] | null = null;
        let h2hLimited = false;
        for (const candidate of h2hSeasonStrCandidates) {
          const result = await getEvents(
            `${base()}/eventsround.php?id=${tsdbLeagueId}&r=${h2hRound}&s=${candidate}`,
          );
          if (result.limited) {
            h2hLimited = true;
            break;
          }
          if (result.events && result.events.length > 0) {
            h2hEvents = result.events;
            break;
          }
        }
        h2hRoundIndex++;
        if (h2hLimited) {
          h2hConsecutiveLimited++;
          continue;
        }
        h2hConsecutiveLimited = 0;
        if (!h2hEvents || h2hEvents.length === 0) {
          h2hConsecutiveEmpty++;
          continue;
        }

        h2hConsecutiveEmpty = 0;
        h2hLastRoundFetched = h2hRound;
        await addH2hAndPersist(h2hEvents, h2hSeasonStr);
      }

      h2hRateLimited =
        h2hConsecutiveLimited >= MAX_CONSECUTIVE_LIMITED;
      h2hComplete =
        !h2hRateLimited &&
        (h2hRoundIndex >= h2hRoundValues.length ||
          h2hConsecutiveEmpty >= 2);
      if (h2hRateLimited) {
        console.warn(
          `[thesportsdb] league ${tsdbLeagueId}: giving up on previous-season H2H pagination after ${MAX_CONSECUTIVE_LIMITED} consecutive rate-limited rounds (resuming next refresh)`,
        );
      }
    }
  }

  const canonicalEvents = dedupeTsdbEvents(canonicalizeTeamIds([
    ...byId.values(),
    ...h2hById.values(),
  ]));
  const currentEventIds = new Set(byId.keys());
  const h2hEventIds = new Set(h2hById.keys());
  const seasonStart = latestCompetitionStart(
    tsdbLeagueId,
    [...byId.values()],
    now,
  );
  const detectedSeasonKey =
    tsdbLeagueId === '4406' && seasonStart
      ? `${expectedSeasonKey}:${seasonStart.slice(0, 10)}`
      : expectedSeasonKey;
  const currentEvents = canonicalEvents.filter(
    (event) =>
      currentEventIds.has(event.idEvent) &&
      (seasonStart === null || eventIso(event) >= seasonStart),
  );
  const h2hEvents = canonicalEvents.filter((event) =>
    h2hEventIds.has(event.idEvent),
  );
  const allEvents = [...currentEvents, ...h2hEvents];

  // Same entry shape as every progress checkpoint; skipped when unchanged.
  await persistProgress();

  if (h2hRateLimited) {
    console.warn(
      `[thesportsdb] previous-season H2H lookup for ${tsdbLeagueId} rate-limited; resuming next refresh`,
    );
  }

  return { events: allEvents, rateLimited, currentSeasonStrs, backfillPending };
}

function decodeHtml(value: string): string {
  return value
    .replace(/&(?:amp|apos|quot|lt|gt|nbsp);/gi, (entity) => {
      const replacements: Record<string, string> = {
        '&amp;': '&',
        '&apos;': "'",
        '&quot;': '"',
        '&lt;': '<',
        '&gt;': '>',
        '&nbsp;': ' ',
      };
      return replacements[entity.toLowerCase()] ?? entity;
    })
    .replace(/&#(?:39|039);/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    );
}

function htmlText(value: string): string {
  return decodeHtml(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function scheduleDate(value: string, season: number): string | null {
  const match = value.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{2,4})?/);
  if (!match) return null;

  const month = [
    'jan',
    'feb',
    'mar',
    'apr',
    'may',
    'jun',
    'jul',
    'aug',
    'sep',
    'oct',
    'nov',
    'dec',
  ].indexOf(match[2].toLowerCase());
  if (month < 0) return null;

  const rawYear = match[3];
  const year = rawYear
    ? rawYear.length === 2
      ? 2000 + Number(rawYear)
      : Number(rawYear)
    : season;
  return new Date(Date.UTC(year, month, Number(match[1]))).toISOString().slice(0, 10);
}

function scheduleEventLink(
  cell: string,
): { id: string; name: string; path: string } | null {
  const match = cell.match(
    /<a[^>]*href=['"](\/event\/(\d+)-[^'"]*)['"][^>]*>([\s\S]*?)<\/a>/i,
  );
  if (!match) return null;
  return { id: match[2], name: htmlText(match[3]), path: match[1] };
}

function scheduleScore(
  value: string,
): { home: string; away: string } | null {
  const match = htmlText(value).match(
    /^\s*(\d+)(?:\s*\([^)]*\))?\s*-\s*(\d+)(?:\s*\([^)]*\))?/,
  );
  return match ? { home: match[1], away: match[2] } : null;
}

function parseUefaScheduleEvents(
  html: string,
  season: number,
): TsdbEvent[] {
  const events: TsdbEvent[] = [];
  const rows = html.matchAll(
    /<tr[^>]*class=['"]season-event-row['"][^>]*>([\s\S]*?)<\/tr>/gi,
  );

  for (const row of rows) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(
      (match) => match[1],
    );
    if (cells.length < 5) continue;

    const home = scheduleEventLink(cells[2]);
    const away = scheduleEventLink(cells[4]);
    const score = scheduleScore(cells[3]);
    const date = scheduleDate(htmlText(cells[0]), season);
    if (!home || !away || !date) continue;

    events.push({
      idEvent: home.id,
      dateEvent: date,
      strStatus: score ? 'FT' : 'NS',
      strSeason: `${season}-${season + 1}`,
      intRound: 400,
      idHomeTeam: '',
      idAwayTeam: '',
      strHomeTeam: home.name,
      strAwayTeam: away.name,
      intHomeScore: score?.home ?? null,
      intAwayScore: score?.away ?? null,
      intHomeScoreHT: null,
      intAwayScoreHT: null,
      eventPagePath: home.path,
    });
  }

  return events;
}

interface ScheduleEventJsonLd {
  '@type'?: string | string[];
  startDate?: string;
  performer?: { name?: string; url?: string }[];
}

function parseUefaEventPage(
  event: TsdbEvent,
  html: string,
): TsdbEvent | null {
  const scripts = html.matchAll(
    /<script[^>]*type=['"]application\/ld\+json['"][^>]*>([\s\S]*?)<\/script>/gi,
  );

  for (const script of scripts) {
    let data: ScheduleEventJsonLd;
    try {
      data = JSON.parse(script[1].trim()) as ScheduleEventJsonLd;
    } catch (err) {
      if (err instanceof SyntaxError) continue;
      throw err;
    }

    const types = Array.isArray(data['@type']) ? data['@type'] : [data['@type']];
    if (!types.includes('SportsEvent') || !data.startDate) continue;
    const performers = data.performer ?? [];
    const home = performers[0];
    const away = performers[1];
    const homeId = home?.url?.match(/\/team\/(\d+)-/)?.[1];
    const awayId = away?.url?.match(/\/team\/(\d+)-/)?.[1];
    if (!homeId || !awayId) continue;

    return {
      ...event,
      dateEvent: data.startDate.slice(0, 10),
      strTimestamp: data.startDate,
      idHomeTeam: homeId,
      idAwayTeam: awayId,
      strHomeTeam: home?.name || event.strHomeTeam,
      strAwayTeam: away?.name || event.strAwayTeam,
    };
  }

  return null;
}

function normalizedTeamName(name: string | null | undefined): string {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function syntheticTeamId(leagueId: string, name: string): string {
  let hash = 2166136261;
  for (const char of `${leagueId}:${normalizedTeamName(name)}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  }
  return `-${(hash >>> 0) + 1}`;
}

function isSyntheticTeamId(id: string): boolean {
  return /^-\d+$/.test(id);
}

/**
 * Schedule-page recovery may only know team names, so it assigns synthetic
 * IDs to completed qualifiers. Prefer a real provider ID whenever another
 * event supplies one, then apply that canonical ID to every matching event.
 */
function canonicalizeTeamIds(events: TsdbEvent[]): TsdbEvent[] {
  const ids = new Map<string, string>();
  const remember = (name: string, id: string) => {
    if (!id) return;
    const key = normalizedTeamName(name);
    if (!key) return;
    const existing = ids.get(key);
    if (!existing || (isSyntheticTeamId(existing) && !isSyntheticTeamId(id))) {
      ids.set(key, id);
    }
  };

  for (const event of events) {
    remember(event.strHomeTeam, event.idHomeTeam);
    remember(event.strAwayTeam, event.idAwayTeam);
  }

  const lookup = (name: string, fallback: string) => {
    const key = normalizedTeamName(name);
    return (key && ids.get(key)) || fallback;
  };

  return events.map((event) => ({
    ...event,
    idHomeTeam: lookup(event.strHomeTeam, event.idHomeTeam),
    idAwayTeam: lookup(event.strAwayTeam, event.idAwayTeam),
  }));
}

function resolveScheduleTeamIds(
  events: TsdbEvent[],
  existingEvents: Iterable<TsdbEvent>,
  tsdbLeagueId: string,
): TsdbEvent[] {
  const ids = new Map<string, string>();
  for (const event of existingEvents) {
    const homeKey = normalizedTeamName(event.strHomeTeam);
    const awayKey = normalizedTeamName(event.strAwayTeam);
    if (event.idHomeTeam && homeKey) ids.set(homeKey, event.idHomeTeam);
    if (event.idAwayTeam && awayKey) ids.set(awayKey, event.idAwayTeam);
  }

  const resolve = (name: string): string => {
    const key = normalizedTeamName(name);
    const known = ids.get(key);
    if (known) return known;
    const generated = syntheticTeamId(tsdbLeagueId, name);
    ids.set(key, generated);
    return generated;
  };

  return events.map((event) => ({
    ...event,
    idHomeTeam: resolve(event.strHomeTeam),
    idAwayTeam: resolve(event.strAwayTeam),
  }));
}

function mergeTsdbEvents(
  existing: TsdbEvent,
  incoming: TsdbEvent,
): TsdbEvent {
  const incomingHasScore =
    incoming.intHomeScore != null && incoming.intAwayScore != null;

  return {
    ...existing,
    dateEvent: incoming.dateEvent || existing.dateEvent,
    strTimestamp: incoming.strTimestamp ?? existing.strTimestamp,
    strStatus:
      incomingHasScore
        ? incoming.strStatus
        : existing.strStatus ?? incoming.strStatus,
    strSeason: incoming.strSeason ?? existing.strSeason,
    intRound: incoming.intRound ?? existing.intRound,
    idHomeTeam: existing.idHomeTeam || incoming.idHomeTeam,
    idAwayTeam: existing.idAwayTeam || incoming.idAwayTeam,
    strHomeTeam: existing.strHomeTeam || incoming.strHomeTeam,
    strAwayTeam: existing.strAwayTeam || incoming.strAwayTeam,
    intHomeScore: incoming.intHomeScore ?? existing.intHomeScore,
    intAwayScore: incoming.intAwayScore ?? existing.intAwayScore,
    intHomeScoreHT: incoming.intHomeScoreHT ?? existing.intHomeScoreHT,
    intAwayScoreHT: incoming.intAwayScoreHT ?? existing.intAwayScoreHT,
    eventPagePath: incoming.eventPagePath ?? existing.eventPagePath,
  };
}

/** Two events of the same pairing this close together are the same fixture. */
const DUPLICATE_FIXTURE_WINDOW_MS = 36 * 60 * 60 * 1000;

function eventQuality(ev: TsdbEvent): number {
  let score = 0;
  if (isFinished(ev)) score += 8;
  if (ev.intHomeScoreHT != null && ev.intAwayScoreHT != null) score += 4;
  if (ev.strTimestamp) score += 2;
  if (!isSyntheticTeamId(ev.idHomeTeam) && !isSyntheticTeamId(ev.idAwayTeam)) score += 1;
  return score;
}

/**
 * TheSportsDB sometimes lists the same fixture under several idEvent values
 * (re-imported events, timezone-shifted dates, schedule-page recovery). The
 * same two teams cannot meet twice in one league within ~1.5 days, so collapse
 * such clusters into the single most complete event.
 */
function dedupeTsdbEvents(events: TsdbEvent[]): TsdbEvent[] {
  const pairKey = (ev: TsdbEvent): string => {
    const a = ev.idHomeTeam || `n:${normalizedTeamName(ev.strHomeTeam)}`;
    const b = ev.idAwayTeam || `n:${normalizedTeamName(ev.strAwayTeam)}`;
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  };
  const timeOf = (ev: TsdbEvent): number => {
    try {
      return Date.parse(eventIso(ev));
    } catch {
      return Number.NaN;
    }
  };

  const groups = new Map<string, TsdbEvent[]>();
  for (const ev of events) {
    const key = pairKey(ev);
    const list = groups.get(key);
    if (list) list.push(ev);
    else groups.set(key, [ev]);
  }

  const dropped = new Set<TsdbEvent>();
  const replaced = new Map<TsdbEvent, TsdbEvent>();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((x, y) => timeOf(x) - timeOf(y));
    let cluster: TsdbEvent[] = [];
    const flush = () => {
      if (cluster.length > 1) {
        const ranked = [...cluster].sort(
          (x, y) =>
            eventQuality(y) - eventQuality(x) ||
            Number(x.idEvent) - Number(y.idEvent),
        );
        const best = ranked[0];
        let merged = best;
        for (const other of ranked.slice(1)) {
          // Fill gaps only (e.g. missing HT score) from the weaker duplicate.
          merged = {
            ...merged,
            intHomeScoreHT: merged.intHomeScoreHT ?? other.intHomeScoreHT,
            intAwayScoreHT: merged.intAwayScoreHT ?? other.intAwayScoreHT,
            strTimestamp: merged.strTimestamp ?? other.strTimestamp,
            intRound: merged.intRound ?? other.intRound,
            strSeason: merged.strSeason ?? other.strSeason,
          };
          dropped.add(other);
        }
        replaced.set(best, merged);
      }
      cluster = [];
    };
    for (const ev of sorted) {
      const last = cluster[cluster.length - 1];
      if (
        last &&
        !(Math.abs(timeOf(ev) - timeOf(last)) <= DUPLICATE_FIXTURE_WINDOW_MS)
      ) {
        flush();
      }
      cluster.push(ev);
    }
    flush();
  }

  if (dropped.size === 0) return events;
  return events
    .filter((ev) => !dropped.has(ev))
    .map((ev) => replaced.get(ev) ?? ev);
}

function isFinished(ev: TsdbEvent): boolean {
  if (ev.intHomeScore === null || ev.intAwayScore === null) return false;
  const status = (ev.strStatus || '').toLowerCase();
  if (
    status.includes('finished') ||
    status === 'ft' ||
    status === 'aet' ||
    status === 'pen' ||
    status === 'match finished' ||
    status === 'after extra time' ||
    status === 'after penalties'
  )
    return true;
  // Some feeds leave status blank but populate scores for played games.
  return status === '' || status === 'null';
}

/**
 * A round event that will not change any more: finished, postponed/cancelled,
 * or so long past without a score that refetching it is pointless.
 */
function isSettledEvent(ev: TsdbEvent, nowMs: number): boolean {
  if (isFinished(ev)) return true;
  if (SETTLED_STATUS_PATTERN.test(ev.strStatus ?? '')) return true;
  try {
    return Date.parse(eventIso(ev)) < nowMs - UNSCORED_EVENT_SETTLED_AFTER_MS;
  } catch {
    return false;
  }
}

function eventIso(ev: TsdbEvent): string {
  // TheSportsDB's strTimestamp is UTC but comes WITHOUT a timezone suffix
  // (e.g. "2026-08-23 16:00:00", "2026-08-23T16:00:00", or the API's
  // "08/23/2026 16:00:00"). `new Date(...)` treats a date-time string with
  // no offset as LOCAL server time, not UTC — on a server whose local tz
  // isn't UTC this silently shifts the kickoff time.
  if (ev.strTimestamp) {
    const raw = ev.strTimestamp.trim();
    const usDate = raw.match(
      /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/,
    );
    if (usDate) {
      const [, month, day, year, hour = '0', minute = '0', second = '0'] =
        usDate;
      return new Date(
        Date.UTC(
          Number(year),
          Number(month) - 1,
          Number(day),
          Number(hour),
          Number(minute),
          Number(second),
        ),
      )
        .toISOString();
    }

    const normalized = raw.replace(' ', 'T');
    const withZone = /[zZ]|[+-]\d\d:?\d\d$/.test(normalized)
      ? normalized
      : `${normalized}Z`;
    const parsed = new Date(withZone);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }

  const dateOnly = new Date(`${ev.dateEvent}T00:00:00Z`);
  if (Number.isNaN(dateOnly.getTime())) {
    throw new Error(
      `[thesportsdb] invalid event date for ${ev.idEvent}: ${ev.dateEvent}`,
    );
  }
  return dateOnly.toISOString();
}

function resultsFrom(ev: TsdbEvent, teamIsHome: boolean): Record<MetricKey, boolean | null> {
  const gh = Number(ev.intHomeScore ?? 0);
  const ga = Number(ev.intAwayScore ?? 0);
  const htAvailable = ev.intHomeScoreHT != null && ev.intAwayScoreHT != null;
  const hh = Number(ev.intHomeScoreHT ?? 0);
  const ha = Number(ev.intAwayScoreHT ?? 0);
  const teamHT = teamIsHome ? hh : ha;
  const oppHT = teamIsHome ? ha : hh;
  const teamFT = teamIsHome ? gh : ga;
  const oppFT = teamIsHome ? ga : gh;
  const total = gh + ga;
  const bothScored = gh >= 1 && ga >= 1;
  const team2H = htAvailable ? teamFT - teamHT : null;
  const opp2H = htAvailable ? oppFT - oppHT : null;

  return {
    // 1st-half metrics need HT scores; null (no data) when unavailable.
    score1H: htAvailable ? teamHT >= 1 : null,
    noScore1H: htAvailable ? teamHT === 0 : null,
    cleanSheet1H: htAvailable ? oppHT === 0 : null,
    noCleanSheet1H: htAvailable ? oppHT >= 1 : null,
    // 2nd-half metrics also need HT scores; null (no data) when unavailable.
    score2H: htAvailable ? (team2H as number) >= 1 : null,
    noScore2H: htAvailable ? (team2H as number) === 0 : null,
    cleanSheet2H: htAvailable ? (opp2H as number) === 0 : null,
    noCleanSheet2H: htAvailable ? (opp2H as number) >= 1 : null,
    win1H: htAvailable ? teamHT > oppHT : null,
    loss1H: htAvailable ? teamHT < oppHT : null,
    win2H: htAvailable ? (team2H as number) > (opp2H as number) : null,
    loss2H: htAvailable ? (team2H as number) < (opp2H as number) : null,
    scoreFT: teamFT >= 1,
    noScoreFT: teamFT === 0,
    cleanSheetFT: oppFT === 0,
    noCleanSheetFT: oppFT >= 1,
    bttsYes: bothScored,
    bttsNo: !bothScored,
    over25: total > 2.5,
    under25: total < 2.5,
  };
}

function emptyHistory(): Record<MetricKey, MatchResult[]> {
  return METRIC_KEYS.reduce(
    (acc, k) => ({ ...acc, [k]: [] as MatchResult[] }),
    {} as Record<MetricKey, MatchResult[]>,
  );
}

/**
 * Build a payload from TheSportsDB. When `onlyLeagueIds` is provided, only those
 * leagues are fetched (used to fill gaps left by the main provider).
 */
export async function buildPayloadFromTheSportsDb(
  now: Date = new Date(),
  onlyLeagueIds?: number[],
  cachedPreviousLeagues?: Set<number>,
): Promise<ScanPayload> {
  providerRequestCount = 0;
  providerRateLimitTripped = false;
  const season = currentSeason(now);
  const fromIso = now.toISOString();
  const toDate = new Date(now);
  toDate.setDate(toDate.getDate() + 7);
  const toIso = toDate.toISOString();

  const rows: TeamStatRow[] = [];
  const matches: NormalizedMatch[] = [];
  const upcomingMatches: NormalizedMatch[] = [];
  const incompleteLeagueIds: number[] = [];
  const fetchedLeagueIds: number[] = [];

  const entries = Object.entries(TSDB_LEAGUE_IDS)
    .filter(
      ([leagueIdStr]) =>
        !onlyLeagueIds || onlyLeagueIds.includes(Number(leagueIdStr)),
    )
    .sort(([a], [b]) => {
      const aIsUefa = a === '2' || a === '3' || a === '848';
      const bIsUefa = b === '2' || b === '3' || b === '848';
      return Number(aIsUefa) - Number(bIsUefa);
    });

  let first = true;
  for (const [leagueIdStr, tsdbId] of entries) {
    // Space out requests to respect the free test key rate limit (this key
    // is shared publicly, so limits can trip even at a modest pace).
    if (!first) await new Promise((r) => setTimeout(r, 2500));
    first = false;

    const leagueId = Number(leagueIdStr);
    const league = leagueById(leagueId);
    if (!league) continue;

    const leagueStartedAt = Date.now();
    console.info(
      `[thesportsdb] starting league ${league.name} (${leagueId}, provider ${tsdbId})`,
    );
    const seasonInfo = leagueSeasonInfo(leagueId, now, season);
    const result = await fetchSeasonEvents(
      tsdbId,
      seasonInfo,
      now,
      cachedPreviousLeagues?.has(leagueId) ?? false,
    );
    const events = dedupeTsdbEvents(result.events);
    fetchedLeagueIds.push(leagueId);
    if (events.length === 0) {
      if (result.rateLimited || result.backfillPending) incompleteLeagueIds.push(leagueId);
      console.info(
        `[thesportsdb] completed league ${league.name} (${leagueId}): no events ` +
          `(${Date.now() - leagueStartedAt}ms)`,
      );
      continue;
    }
    const competitionStart = latestCompetitionStart(tsdbId, events, now);

    interface TeamAgg {
      id: string;
      name: string;
      played: { ev: TsdbEvent; home: boolean; phase: CompetitionPhase }[];
      previousPlayed: { ev: TsdbEvent; home: boolean; phase: CompetitionPhase }[];
      matchLog: H2HMatch[];
      next?: {
        fixtureId: number;
        date: string;
        opponent: string;
        opponentId: string;
        home: boolean;
        phase: CompetitionPhase;
        round?: string | number;
      };
    }
    const teams = new Map<string, TeamAgg>();
    const ensure = (id: string, name: string): TeamAgg => {
      let t = teams.get(id);
      if (!t) {
        t = { id, name, played: [], previousPlayed: [], matchLog: [] };
        teams.set(id, t);
      }
      return t;
    };

    // Events tagged with a prior season's strSeason (e.g. leftover matches
    // from eventspastleague.php, which isn't season-scoped) must be excluded
    // from the "played" history — otherwise a league whose new season just
    // started (1-2 finished matches) can look like it has many more played
    // matches than it actually does this season.
    const currentSeasonStrs = new Set(result.currentSeasonStrs);
    const previousSeasonStrs = new Set(
      seasonInfo.previous.filter((value) => !currentSeasonStrs.has(value)),
    );
    const isCurrentSeasonEvent = (ev: TsdbEvent): boolean => {
      if (ev.strSeason) return currentSeasonStrs.has(ev.strSeason);
      return eventIso(ev) >= seasonInfo.startIso;
    };
    const isPreviousSeasonEvent = (ev: TsdbEvent): boolean =>
      Boolean(ev.strSeason && previousSeasonStrs.has(ev.strSeason));
    /** Season number used in match logs. It must agree with the
     * current/previous classification: e.g. J1's Feb–Jun 2026 special season
     * ("2026") precedes the current "2026-2027" season, so it is labelled as
     * the previous season rather than colliding with the current one. */
    const matchLogSeasonOf = (ev: TsdbEvent): number => {
      if (isCurrentSeasonEvent(ev)) return season;
      if (isPreviousSeasonEvent(ev)) return season - 1;
      return Math.min(seasonNumberOf(ev), season - 2);
    };

    /** Parses TheSportsDB's "2026-2027"/"2026" strSeason into a start-year
     * number for head-to-head display; falls back to the current season. */
    const seasonNumberOf = (ev: TsdbEvent): number => {
      const m = (ev.strSeason ?? '').match(/^(\d{4})/);
      return m ? Number(m[1]) : season;
    };

    for (const ev of events) {
      const home = ensure(ev.idHomeTeam, ev.strHomeTeam);
      const away = ensure(ev.idAwayTeam, ev.strAwayTeam);
      const iso = eventIso(ev);
      const phase = leaguePhaseForRound(leagueId, ev.intRound);
      if (isFinished(ev)) {
        const eventSeason = isCurrentSeasonEvent(ev)
          ? season
          : isPreviousSeasonEvent(ev)
            ? season - 1
            : null;
        if (
          eventSeason !== null &&
          (eventSeason !== season ||
            competitionStart === null ||
            iso >= competitionStart)
        ) {
          matches.push({
            key: `thesportsdb|${leagueId}|${eventSeason}|${phase}|${ev.idEvent}`,
            source: 'thesportsdb',
            providerMatchId: ev.idEvent,
            leagueId,
            season: eventSeason,
            phase,
            status: 'finished',
            date: iso,
            homeTeamId: ev.idHomeTeam,
            awayTeamId: ev.idAwayTeam,
            homeTeam: ev.strHomeTeam,
            awayTeam: ev.strAwayTeam,
            homeGoals:
              ev.intHomeScore === null || ev.intHomeScore === undefined
                ? null
                : Number(ev.intHomeScore),
            awayGoals:
              ev.intAwayScore === null || ev.intAwayScore === undefined
                ? null
                : Number(ev.intAwayScore),
            homeHalfTimeGoals:
              ev.intHomeScoreHT === null || ev.intHomeScoreHT === undefined
                ? null
                : Number(ev.intHomeScoreHT),
            awayHalfTimeGoals:
              ev.intAwayScoreHT === null || ev.intAwayScoreHT === undefined
                ? null
                : Number(ev.intAwayScoreHT),
            round: ev.intRound ?? undefined,
            updatedAt: now.toISOString(),
          });
        }
        // matchLog keeps ALL finished events from this league (current +
        // whatever prior-season history the feed returned) — used only for
        // head-to-head display, scoped to this one tournament/league.
        home.matchLog.push({
          fixtureId: Number(ev.idEvent),
          date: iso,
          season: matchLogSeasonOf(ev),
          phase,
          homeTeam: ev.strHomeTeam,
          awayTeam: ev.strAwayTeam,
          homeGoals: Number(ev.intHomeScore ?? 0),
          awayGoals: Number(ev.intAwayScore ?? 0),
        });
        away.matchLog.push(home.matchLog[home.matchLog.length - 1]);
        if (isCurrentSeasonEvent(ev)) {
          home.played.push({ ev, home: true, phase });
          away.played.push({ ev, home: false, phase });
        } else if (isPreviousSeasonEvent(ev)) {
          home.previousPlayed.push({ ev, home: true, phase });
          away.previousPlayed.push({ ev, home: false, phase });
        }
      } else if (iso >= fromIso && iso <= toIso) {
        const upcomingMatch: NormalizedMatch = {
          key: `thesportsdb|${leagueId}|${season}|${phase}|${ev.idEvent}`,
          source: 'thesportsdb',
          providerMatchId: ev.idEvent,
          leagueId,
          season,
          phase,
          status: 'scheduled',
          date: iso,
          homeTeamId: ev.idHomeTeam,
          awayTeamId: ev.idAwayTeam,
          homeTeam: ev.strHomeTeam,
          awayTeam: ev.strAwayTeam,
          round: ev.intRound ?? undefined,
          updatedAt: now.toISOString(),
        };
        matches.push(upcomingMatch);
        upcomingMatches.push(upcomingMatch);
        const homeNext = {
          fixtureId: Number(ev.idEvent),
          date: iso,
          opponent: ev.strAwayTeam,
          opponentId: ev.idAwayTeam,
          home: true,
          phase,
          round: ev.intRound ?? undefined,
        };
        const awayNext = {
          fixtureId: Number(ev.idEvent),
          date: iso,
          opponent: ev.strHomeTeam,
          opponentId: ev.idHomeTeam,
          home: false,
          phase,
          round: ev.intRound ?? undefined,
        };
        if (!home.next || iso < home.next.date) home.next = homeNext;
        if (!away.next || iso < away.next.date) away.next = awayNext;
      }
    }

    const rankingNeeded = events.some((ev) => {
      if (isFinished(ev)) return false;
      const iso = eventIso(ev);
      if (iso < fromIso || iso > toIso) return false;
      const phase = leaguePhaseForRound(leagueId, ev.intRound);
      return canUseLeagueRanking(leagueId, ev.intRound, phase);
    });
    // Skip the table when the provider already blocked this league's requests
    // (Cloudflare/429): it would fail the same way and cost another request.
    const standings = rankingNeeded && !result.rateLimited
      ? await fetchLeagueTable(tsdbId, result.currentSeasonStrs, () => {
          result.rateLimited = true;
        })
      : new Map<string, number>();

    const oddsMap = await fetchLeagueOdds(leagueId);

    for (const t of teams.values()) {
      if (!t.next) continue;
      const phase = t.next.phase ?? 'main';
      const played = [...t.played]
        .filter((match) => match.phase === phase)
        .sort((a, b) => eventIso(b.ev).localeCompare(eventIso(a.ev)));

      // Latest-5 overall W/D/L results (most recent first).
      const form = played.slice(0, 5).map(({ ev, home }) => {
        const gh = Number(ev.intHomeScore ?? 0);
        const ga = Number(ev.intAwayScore ?? 0);
        return outcomeFor(home ? gh : ga, home ? ga : gh);
      });

      const seasonHist = emptyHistory();
      for (const { ev, home } of played) {
        const results = resultsFrom(ev, home);
        for (const k of METRIC_KEYS) {
          seasonHist[k].push({
            fixtureId: Number(ev.idEvent),
            date: eventIso(ev),
            opponent: home ? ev.strAwayTeam : ev.strHomeTeam,
            hit: results[k],
            teamFirstHalfGoals: home ? Number(ev.intHomeScoreHT) : Number(ev.intAwayScoreHT),
            opponentFirstHalfGoals: home ? Number(ev.intAwayScoreHT) : Number(ev.intHomeScoreHT),
            teamSecondHalfGoals: home
              ? Number(ev.intHomeScore) - Number(ev.intHomeScoreHT)
              : Number(ev.intAwayScore) - Number(ev.intAwayScoreHT),
            opponentSecondHalfGoals: home
              ? Number(ev.intAwayScore) - Number(ev.intAwayScoreHT)
              : Number(ev.intHomeScore) - Number(ev.intHomeScoreHT),
          });
        }
      }

      const lastNHist = emptyHistory();
      for (const k of METRIC_KEYS) lastNHist[k] = seasonHist[k].slice(0, 10);

      const previousPhasePlayed = t.previousPlayed
        .filter((match) => match.phase === phase)
        .sort((a, b) => eventIso(b.ev).localeCompare(eventIso(a.ev)));
      const previousHist = emptyHistory();
      for (const { ev, home } of previousPhasePlayed) {
        const results = resultsFrom(ev, home);
        for (const k of METRIC_KEYS) {
          previousHist[k].push({
            fixtureId: Number(ev.idEvent),
            date: eventIso(ev),
            opponent: home ? ev.strAwayTeam : ev.strHomeTeam,
            hit: results[k],
            teamFirstHalfGoals: home ? Number(ev.intHomeScoreHT) : Number(ev.intAwayScoreHT),
            opponentFirstHalfGoals: home ? Number(ev.intAwayScoreHT) : Number(ev.intHomeScoreHT),
            teamSecondHalfGoals: home
              ? Number(ev.intHomeScore) - Number(ev.intHomeScoreHT)
              : Number(ev.intAwayScore) - Number(ev.intAwayScoreHT),
            opponentSecondHalfGoals: home
              ? Number(ev.intAwayScore) - Number(ev.intAwayScoreHT)
              : Number(ev.intHomeScore) - Number(ev.intHomeScoreHT),
          });
        }
      }

      const implied = impliedForTeam(oddsMap, t.next, t.name);

      const matchLog = [...t.matchLog]
        .filter((match) => matchBelongsToLeaguePhase(leagueId, phase, match.phase))
        .sort((a, b) => b.date.localeCompare(a.date));

      const rankingAllowed = canUseLeagueRanking(
        leagueId,
        t.next.round,
        phase,
      );
      const teamRank =
        rankingAllowed
          ? standings.get(t.id) ?? standings.get(normalizedTeamName(t.name))
          : undefined;
      const opponentRank = rankingAllowed
        ? standings.get(t.next.opponentId) ??
          standings.get(normalizedTeamName(t.next.opponent))
        : undefined;

      rows.push({
        teamId: Number(t.id),
        teamName: t.name,
        leagueId,
        leagueName: leagueNameForPhase(leagueId, phase),
        teamRank,
        seasonMatchesPlayed: played.length,
        form,
        lastN: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(lastNHist[k], implied[k]) }),
          {} as TeamStatRow['lastN'],
        ),
        season: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(seasonHist[k], implied[k]) }),
          {} as TeamStatRow['season'],
        ),
        previousSeason: METRIC_KEYS.reduce(
          (acc, k) => ({ ...acc, [k]: aggregateMetric(previousHist[k], implied[k]) }),
          {} as NonNullable<TeamStatRow['previousSeason']>,
        ),
        previousSeasonMatchesPlayed: previousPhasePlayed.length,
        matchLog,
        nextFixture: {
          fixtureId: t.next.fixtureId,
          date: t.next.date,
          opponent: t.next.opponent,
          opponentRank,
          home: t.next.home,
          phase: t.next.phase,
          round: t.next.round,
        },
      });
    }
    if (result.rateLimited || result.backfillPending) incompleteLeagueIds.push(leagueId);
    console.info(
      `[thesportsdb] completed league ${league.name} (${leagueId}): ` +
        `${events.length} events, ${rows.filter((row) => row.leagueId === leagueId).length} rows ` +
        `(${Date.now() - leagueStartedAt}ms)`,
    );
  }

  return {
    generatedAt: new Date().toISOString(),
    source: 'thesportsdb',
    season,
    rows,
    matches,
    upcomingMatches,
    incompleteLeagueIds,
    fetchedLeagueIds,
  };
}
