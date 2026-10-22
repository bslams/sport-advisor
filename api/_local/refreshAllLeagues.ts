// Sequentially refresh every configured TheSportsDB league.
// UEFA runs last and each competition gets its own request budget.
// Usage: npm run refresh:all-leagues [-- --force]
import './loadEnv';
import { LEAGUE_IDS, UEFA_LEAGUE_IDS } from '../../shared/leagues.js';
import { main as refreshLeague } from './refreshLeague.js';

const force = process.argv.includes('--force');
const nonUefa = LEAGUE_IDS.filter(
  (leagueId) => !UEFA_LEAGUE_IDS.includes(leagueId as (typeof UEFA_LEAGUE_IDS)[number]),
);
for (const leagueId of [...nonUefa, ...UEFA_LEAGUE_IDS]) {
  process.argv = [
    process.argv[0],
    process.argv[1],
    `--leagueId=${leagueId}`,
    ...(UEFA_LEAGUE_IDS.includes(leagueId as (typeof UEFA_LEAGUE_IDS)[number])
      ? ['--maxRequests=10']
      : []),
    ...(force ? ['--force'] : []),
  ];
  await refreshLeague();
}
