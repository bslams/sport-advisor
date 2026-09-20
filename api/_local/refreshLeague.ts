// Refresh one TheSportsDB league and merge it into the retained payload.
// Usage: npm run refresh:league -- --leagueId=78 [--maxRequests=10]
import './loadEnv';
import { buildPayloadFromTheSportsDb } from '../../server/lib/theSportsDb.js';
import {
  mergeNormalizedMatchCache,
  readNormalizedMatchCache,
  writeNormalizedMatchCache,
  writePayload,
} from '../../server/lib/cache.js';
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

  const maxRequests = argument('maxRequests');
  if (maxRequests !== undefined) process.env.THESPORTSDB_MAX_REQUESTS = maxRequests;

  const now = new Date();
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
  if (payload.rows.length === 0) {
    console.warn(`[refresh:league] no rows returned for ${leagueById(leagueId)!.name}`);
    return;
  }

  const merged = mergeNormalizedMatchCache(existing, payload, now);
  if (!merged.payload) throw new Error('The league refresh produced no payload');
  await Promise.all([
    writeNormalizedMatchCache(merged),
    writePayload(merged.payload),
  ]);
  console.log(
    `[refresh:league] completed ${leagueById(leagueId)!.name}: ` +
      `${payload.rows.length} rows, ${payload.matches?.length ?? 0} matches`,
  );
}
