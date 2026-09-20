// Local test runner for the daily job: `npm run cron:local`.
// Loads .env, refreshes the payload, and (if Gmail creds exist) sends the email.
import './loadEnv';
import { refreshPayload } from '../lib/dataService.js';
import { sendDailyEmail } from '../lib/email.js';
import { buildEmailSubject } from '../../shared/emailContent.js';

async function postSocialViaApi(): Promise<unknown> {
  const endpoint =
    process.env.SOCIAL_POST_API_URL || 'http://localhost:3001/api/social/post';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: process.env.SOCIAL_POST_API_SECRET
      ? { Authorization: `Bearer ${process.env.SOCIAL_POST_API_SECRET}` }
      : undefined,
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Social API failed (${response.status}): ${body}`);
  }
  return JSON.parse(body) as unknown;
}

async function main() {
  const now = new Date();
  const payload = await refreshPayload(now);
  console.log(`Built payload: source=${payload.source}, rows=${payload.rows.length}`);
  console.log('Subject:', buildEmailSubject(payload, now));
  const result = await sendDailyEmail(payload, now);
  console.log('Email result:', result);
  if (payload.refreshStatus?.complete !== true) {
    console.log('Social result:', {
      enabled: true,
      posted: 0,
      reason: 'refresh-incomplete',
      refreshStatus: payload.refreshStatus,
    });
    return;
  }
  console.log('Social result:', await postSocialViaApi());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
