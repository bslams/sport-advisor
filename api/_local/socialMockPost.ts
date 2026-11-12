// Publish a clearly-labelled TEST post to X, Threads and Instagram using mock data.
// Threads/Instagram need the deployed /api/social/media to support ?mock=1.
// Usage: npx tsx api/_local/socialMockPost.ts [--only=x,threads,instagram]
import './loadEnv.js';
import {
  MOCK_SOCIAL_MATCHES,
  buildMockShortCaption,
  buildMockSocialCaption,
  renderSocialImage,
} from '../../server/lib/socialPublisher.js';
import { isXConfigured, publishToX } from '../../server/lib/xPublisher.js';
import { isThreadsConfigured, publishToThreads } from '../../server/lib/threadsPublisher.js';
import { isInstagramConfigured, publishToInstagram } from '../../server/lib/instagramPublisher.js';

const onlyArg = process.argv.find((arg) => arg.startsWith('--only='));
const only = onlyArg
  ? onlyArg.slice('--only='.length).split(',').map((value) => value.trim().toLowerCase())
  : ['x', 'threads', 'instagram'];

async function mockImageUrl(): Promise<string> {
  const base = (process.env.SOCIAL_MEDIA_BASE_URL || process.env.TIKTOK_MEDIA_BASE_URL || '')
    .replace(/\/+$/, '');
  if (!base) throw new Error('SOCIAL_MEDIA_BASE_URL (or TIKTOK_MEDIA_BASE_URL) is required');
  const today = new Date().toISOString().slice(0, 10);
  const url = `${base}?date=${today}&batch=0&mock=1&v=${Date.now()}`;
  const check = await fetch(url);
  if (!check.ok || !check.headers.get('content-type')?.includes('image/jpeg')) {
    throw new Error(`Mock image not served (${check.status}). Deploy first.`);
  }
  return url;
}

const run = async (name: string, configured: boolean, post: () => Promise<string>) => {
  if (!only.includes(name)) return;
  if (!configured) {
    console.log(`[social:mock] ${name}: skipped (not configured)`);
    return;
  }
  try {
    console.log(`[social:mock] ${name}: posted id=${await post()}`);
  } catch (error) {
    console.error(`[social:mock] ${name}: FAILED`, error instanceof Error ? error.message : error);
  }
};

await run('x', isXConfigured(), () =>
  publishToX(buildMockShortCaption(270, ['FootballStats']), renderSocialImage(MOCK_SOCIAL_MATCHES)),
);
await run('threads', isThreadsConfigured(), async () =>
  publishToThreads(buildMockShortCaption(500, ['FootballStats']), await mockImageUrl()),
);
await run('instagram', isInstagramConfigured(), async () =>
  publishToInstagram(buildMockSocialCaption(), await mockImageUrl()),
);

