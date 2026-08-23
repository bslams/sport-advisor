// Local test runner for the daily job: `npm run cron:local`.
// Loads .env, refreshes the payload, and (if Gmail creds exist) sends the email.
import './loadEnv';
import { refreshPayload } from '../lib/dataService.js';
import { sendDailyEmail } from '../lib/email.js';
import { buildEmailSubject } from '../../shared/emailContent.js';

async function main() {
  const now = new Date();
  const payload = await refreshPayload(now);
  console.log(`Built payload: source=${payload.source}, rows=${payload.rows.length}`);
  console.log('Subject:', buildEmailSubject(payload, now));
  const result = await sendDailyEmail(payload, now);
  console.log('Email result:', result);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

