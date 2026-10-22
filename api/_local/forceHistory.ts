// Force-refresh ALL current-season history rounds (up to the upcoming round)
// for every TheSportsDB-backed league, one round at a time, with a persisted
// per-round force flag:
//   - flag 'Y' = round already force-updated in this cycle → never refetched
//   - flag 'N' = round still to force-update → fetched on this / the next run
// A league whose rounds are all 'Y' is skipped without any provider request.
// If TheSportsDB rate-limits/blocks the run, the job stops; run it again later
// and it continues with the remaining 'N' rounds. Reset flags with
// `npm run force:reset`.
//
// Usage:
//   npm run force:history                     # all leagues
//   npm run force:history -- --leagueId=262   # one league
import './loadEnv';
import { LEAGUE_IDS, UEFA_LEAGUE_IDS, leagueById } from '../../shared/leagues.js';
import {
  readForceHistoryStatus,
  theSportsDbRateLimited,
  TSDB_SUPPORTED_LEAGUE_IDS,
} from '../../server/lib/theSportsDb.js';
import { main as refreshLeague } from './refreshLeague.js';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

const onlyLeagueId = argument('leagueId');
const isUefa = (id: number) =>
  UEFA_LEAGUE_IDS.includes(id as (typeof UEFA_LEAGUE_IDS)[number]);
const ordered = [
  ...LEAGUE_IDS.filter((id) => !isUefa(id)),
  ...LEAGUE_IDS.filter((id) => isUefa(id)),
].filter((id) => TSDB_SUPPORTED_LEAGUE_IDS.includes(id));
const leagueIds = onlyLeagueId ? ordered.filter((id) => id === Number(onlyLeagueId)) : ordered;
if (onlyLeagueId && leagueIds.length === 0) {
  throw new Error(`League ${onlyLeagueId} is not a TheSportsDB-backed league`);
}

// Enables force mode inside the TheSportsDB fetcher (per-round force flags).
process.env.THESPORTSDB_FORCE_HISTORY = '1';
const scriptArgs = process.argv.slice(0, 2);

const done: string[] = [];
const pending: string[] = [];
let stoppedByRateLimit = false;

for (const leagueId of leagueIds) {
  const name = leagueById(leagueId)?.name ?? String(leagueId);
  const before = await readForceHistoryStatus(leagueId);
  if (before?.complete) {
    console.info(
      `[force:history] ${name} (${leagueId}): all rounds already force-updated (flag Y); skipping`,
    );
    done.push(name);
    continue;
  }

  console.info(`[force:history] ${name} (${leagueId}): force-updating rounds with flag N`);
  // --force bypasses the "already fetched today" skip; no request cap.
  process.argv = [...scriptArgs, `--leagueId=${leagueId}`, '--force'];
  try {
    await refreshLeague();
  } catch (err) {
    console.error(`[force:history] ${name} (${leagueId}) failed`, err);
  }

  const after = await readForceHistoryStatus(leagueId);
  const flagged = after?.forcedRounds ?? [];
  console.info(
    `[force:history] ${name} (${leagueId}): flag Y rounds ` +
      `${flagged.length > 0 ? flagged.join(', ') : 'none'}; ` +
      (after?.complete ? 'complete' : 'NOT complete (continues next run)'),
  );
  (after?.complete ? done : pending).push(name);

  if (theSportsDbRateLimited()) {
    stoppedByRateLimit = true;
    console.warn(
      '[force:history] TheSportsDB is rate-limiting/blocking requests; stopping this run. ' +
        'Wait a few minutes and run `npm run force:history` again to continue.',
    );
    break;
  }
}

const notStarted = leagueIds
  .map((id) => leagueById(id)?.name ?? String(id))
  .filter((name) => !done.includes(name) && !pending.includes(name));
console.info(
  `[force:history] summary: complete ${done.length}/${leagueIds.length}` +
    (pending.length > 0 ? `; incomplete: ${pending.join(', ')}` : '') +
    (notStarted.length > 0 ? `; not started: ${notStarted.join(', ')}` : ''),
);
if (stoppedByRateLimit || pending.length > 0 || notStarted.length > 0) {
  console.info('[force:history] run `npm run force:history` again to continue.');
} else {
  console.info(
    '[force:history] all leagues force-updated. Run `npm run force:reset` to start a new cycle.',
  );
}

