// Fetch the latest data once and print a summary (no email). `npm run fetch:latest`.
import './loadEnv';
import { refreshPayload } from '../../server/lib/dataService.js';
import { LEAGUES } from '../../shared/leagues.js';

async function main() {
  const payload = await refreshPayload(new Date());
  console.log('\n=== Latest data fetched ===');
  console.log('source:', payload.source);
  console.log('season:', payload.season);
  console.log('generatedAt:', payload.generatedAt);
  console.log('total team rows:', payload.rows.length);

  // Rows per league.
  console.log('\nRows per league:');
  for (const lg of LEAGUES) {
    const n = payload.rows.filter((r) => r.leagueId === lg.id).length;
    if (n > 0) console.log(`  ${lg.name.padEnd(28)} ${n}`);
  }

  // A quick peek at the first few teams.
  console.log('\nSample teams:');
  for (const r of payload.rows.slice(0, 8)) {
    console.log(
      `  ${r.teamName.padEnd(24)} ${r.leagueName.padEnd(20)} played=${r.seasonMatchesPlayed}`,
    );
  }
  console.log('');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
