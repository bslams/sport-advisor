// Local test runner for the daily job: `npm run cron:local`.
// Loads .env, refreshes the payload, and (if Gmail creds exist) sends the email.
import './loadEnv';
import { refreshPayload } from '../../server/lib/dataService.js';
import { sendDailyEmail } from '../../server/lib/email.js';
import {
  publishSocialMatches,
  selectSocialMatches,
} from '../../server/lib/socialPublisher.js';
import { hasSocialPostForDate } from '../../server/lib/socialPostStatus.js';
import { buildEmailSubject } from '../../shared/emailContent.js';

const TIME_ZONE = 'Asia/Bangkok';

function bangkokDate(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
}

async function postSocial(
  payload: Awaited<ReturnType<typeof refreshPayload>>,
  now: Date,
): Promise<unknown> {
  const date = bangkokDate(now);
  if (await hasSocialPostForDate(date)) {
    return {
      enabled: true,
      posted: 0,
      reason: 'already-posted',
      date,
    };
  }

  const selection = selectSocialMatches(payload, now);
  if (selection.matches.length === 0) {
    return {
      enabled: true,
      posted: 0,
      selected: 0,
      reason: 'no-qualifying-matches',
      window: selection.windowKey,
    };
  }

  const endpoint = process.env.SOCIAL_POST_API_URL?.trim();
  if (!endpoint) {
    const facebookConfigured =
      process.env.FACEBOOK_PAGE_ID && process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
    const tiktokConfigured =
      process.env.TIKTOK_MEDIA_BASE_URL &&
      (process.env.TIKTOK_ACCESS_TOKEN || process.env.TIKTOK_REFRESH_TOKEN);
    if (!facebookConfigured && !tiktokConfigured) {
      return {
        enabled: false,
        posted: 0,
        reason: 'not-configured',
      };
    }
    // publishSocialMatches saves the latest-post record itself.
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
  // The remote endpoint saves the latest-post record in the shared Redis.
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
