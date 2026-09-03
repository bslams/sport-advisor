// Refresh one UEFA competition with a strict provider request budget.
// Usage: npm run refresh:uefa -- --leagueId=2 [--maxRequests=10]
import './loadEnv';
import { UEFA_LEAGUE_IDS, leagueById } from '../../shared/leagues.js';
import { main as refreshLeague } from './refreshLeague.js';

const leagueId = Number(
  process.argv.find((value) => value.startsWith('--leagueId='))?.slice('--leagueId='.length),
);
if (!UEFA_LEAGUE_IDS.includes(leagueId as (typeof UEFA_LEAGUE_IDS)[number])) {
  throw new Error('Usage: npm run refresh:uefa -- --leagueId=2|3|848');
}

await refreshLeague();
