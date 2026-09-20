// Local test runner for the daily job: `npm run cron:local`.
// Loads .env, refreshes the payload, and (if Gmail creds exist) sends the email.
import './loadEnv';
import { refreshPayload } from '../lib/dataService.js';
import { sendDailyEmail } from '../lib/email.js';
import { publishSocialMatches } from '../lib/socialPublisher.js';
import { buildEmailSubject } from '../../shared/emailContent.js';

async function postSocial(
  payload: Awaited<ReturnType<typeof refreshPayload>>,
  now: Date,
): Promise<unknown> {
  const endpoint = process.env.SOCIAL_POST_API_URL?.trim();
  if (!endpoint) {
    if (!process.env.FACEBOOK_PAGE_ID || !process.env.FACEBOOK_PAGE_ACCESS_TOKEN) {
      return {
        enabled: false,
        posted: 0,
        reason: 'not-configured',
      };
    }
    return publishSocialMatches(payload, now, { force: true });
  }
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
  console.log('Social result:', await postSocial(payload, now));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
