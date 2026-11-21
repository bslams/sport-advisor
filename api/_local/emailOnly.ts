// Send the daily email using the LATEST STORED data, without refreshing.
// `npm run email:local`. Useful to test/send the email off the current cache.
// Always sends (forced), even if today's email was already sent.
import './loadEnv';
import { getPayload } from '../../server/lib/dataService.js';
import { sendDailyEmail } from '../../server/lib/email.js';
import { buildEmailSubject } from '../../shared/emailContent.js';

async function main() {
  const now = new Date();
  const payload = await getPayload();
  console.log(
    `Using stored payload: source=${payload.source}, rows=${payload.rows.length}, generatedAt=${payload.generatedAt}`,
  );
  console.log('Subject:', buildEmailSubject(payload, now));
  // Always force: send even if today's email was already sent or the refresh is incomplete.
  const result = await sendDailyEmail(payload, now, {}, { force: true });
  console.log('Email result:', result);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
