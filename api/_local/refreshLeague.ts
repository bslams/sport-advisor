// Refresh one TheSportsDB league and merge it into the retained payload.
// Usage: npm run refresh:league -- --leagueId=78 [--maxRequests=10] [--force]
// A league already completed today (per the persisted daily refresh status)
// is skipped without calling the provider unless --force is given.
import './loadEnv';
import { buildPayloadFromTheSportsDb } from '../../server/lib/theSportsDb.js';
import {
  mergeNormalizedMatchCache,
  readNormalizedMatchCache,
  readPayload,
  writeNormalizedMatchCache,
  writePayload,
} from '../../server/lib/cache.js';
import {
  recordLeagueRefresh,
  todaysRefreshStatus,
} from '../../server/lib/dataService.js';
import { currentSeason, leagueById } from '../../shared/leagues.js';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

export async function main() {
  const leagueId = Number(argument('leagueId'));
  if (!Number.isInteger(leagueId) || !leagueById(leagueId)) {
    throw new Error('Usage: npm run refresh:league -- --leagueId=<configured league id>');
  }
  const leagueName = leagueById(leagueId)!.name;
  const force = process.argv.includes('--force');

  const maxRequests = argument('maxRequests');
  if (maxRequests !== undefined) process.env.THESPORTSDB_MAX_REQUESTS = maxRequests;
  else delete process.env.THESPORTSDB_MAX_REQUESTS;

  const now = new Date();
  const cachedPayload = await readPayload();
  const status = todaysRefreshStatus(cachedPayload, now);
  if (!force && status?.completedLeagueIds.includes(leagueId)) {
    console.info(
      `[refresh:league] ${leagueName} already completed fetching today (${status.date}); ` +
        'skipping provider requests (use --force to refetch)',
    );
    return;
  }

  const existing = await readNormalizedMatchCache();
  const previousSeason = currentSeason(now) - 1;
  const cachedPrevious = new Set(
    (existing?.matches ?? [])
      .filter(
        (match) =>
          match.source === 'thesportsdb' &&
          match.season === previousSeason &&
          match.status === 'finished' &&
          match.leagueId === leagueId,
      )
      .map((match) => match.leagueId),
  );
  const payload = await buildPayloadFromTheSportsDb(now, [leagueId], cachedPrevious);
  const refreshStatus = recordLeagueRefresh(
    status,
    [leagueId],
    payload.incompleteLeagueIds ?? [],
    now,
  );

  if (payload.rows.length === 0) {
    console.warn(`[refresh:league] no rows returned for ${leagueName}`);
    // Still persist today's status so the daily refresh does not refetch a
    // league that was fetched successfully but has no upcoming fixture.
    if (cachedPayload) await writePayload({ ...cachedPayload, refreshStatus });
    return;
  }

  const merged = mergeNormalizedMatchCache(existing, payload, now);
  if (!merged.payload) throw new Error('The league refresh produced no payload');
  await Promise.all([
    writeNormalizedMatchCache(merged),
    // Keep today's refresh status; previously it was dropped here, so the
    // next daily refresh re-fetched every league from every provider.
    writePayload({ ...merged.payload, refreshStatus }),
  ]);
  console.log(
    `[refresh:league] completed ${leagueName}: ` +
      `${payload.rows.length} rows, ${payload.matches?.length ?? 0} matches` +
      (refreshStatus.completedLeagueIds.includes(leagueId)
        ? ' (marked completed for today)'
        : ' (incomplete; will retry)'),
  );
}

