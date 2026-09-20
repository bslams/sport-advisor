import './loadEnv';
import { resetDailyRefreshStatus } from '../../server/lib/dataService.js';

async function main() {
  const payload = await resetDailyRefreshStatus(new Date());
  console.log(
    `Reset today's refresh status for ${payload.rows.length} cached team row(s). ` +
      'Cached matches and history were preserved.',
  );
  console.log('Run npm run fetch:latest to retry every league.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
