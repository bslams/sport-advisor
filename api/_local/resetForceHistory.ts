// Reset force-history flags back to 'N' so the next `npm run force:history`
// force-updates every history round again. Cached matches are NOT deleted.
//
// Usage:
//   npm run force:reset                     # all leagues
//   npm run force:reset -- --leagueId=262   # one league
import './loadEnv';
import { leagueById } from '../../shared/leagues.js';
import {
  resetForceHistoryFlags,
  TSDB_SUPPORTED_LEAGUE_IDS,
} from '../../server/lib/theSportsDb.js';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

const onlyLeagueId = argument('leagueId');
if (onlyLeagueId && !TSDB_SUPPORTED_LEAGUE_IDS.includes(Number(onlyLeagueId))) {
  throw new Error(`League ${onlyLeagueId} is not a TheSportsDB-backed league`);
}

const reset = await resetForceHistoryFlags(
  onlyLeagueId ? [Number(onlyLeagueId)] : undefined,
);
console.info(
  reset.length > 0
    ? `[force:reset] force flags reset to N for: ${reset
        .map((id) => `${leagueById(id)?.name ?? id} (${id})`)
        .join(', ')}`
    : '[force:reset] no force flags were set; nothing to reset',
);

