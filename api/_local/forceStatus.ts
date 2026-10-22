// Show force-history progress per league (no provider requests).
// Usage: npm run force:status [-- --leagueId=262]
import './loadEnv';
import { LEAGUE_IDS, leagueById } from '../../shared/leagues.js';
import {
  readForceHistoryStatus,
  TSDB_SUPPORTED_LEAGUE_IDS,
} from '../../server/lib/theSportsDb.js';

const prefix = '--leagueId=';
const only = process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
const leagueIds = LEAGUE_IDS.filter(
  (id) => TSDB_SUPPORTED_LEAGUE_IDS.includes(id) && (!only || id === Number(only)),
);

for (const leagueId of leagueIds) {
  const status = await readForceHistoryStatus(leagueId);
  const flagged = status?.forcedRounds ?? [];
  console.info(
    `${status?.complete ? '[complete]  ' : '[pending]   '}` +
      `${leagueById(leagueId)?.name ?? leagueId} (${leagueId}): flag Y rounds ` +
      `${flagged.length > 0 ? flagged.join(', ') : 'none'}`,
  );
}

