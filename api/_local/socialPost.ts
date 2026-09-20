// Standalone social publisher for GitHub Actions and manual runs.
import './loadEnv';
import { getPayload } from '../../server/lib/dataService.js';
import { publishSocialMatches } from '../../server/lib/socialPublisher.js';

async function main() {
  const now = new Date();
  const payload = await getPayload();
  console.log(
    `Loaded cached payload: rows=${payload.rows.length}`,
  );
  console.log(
    'Social result:',
    await publishSocialMatches(payload, now, { force: true }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
