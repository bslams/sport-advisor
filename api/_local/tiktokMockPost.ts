// Publish a clearly-labelled TEST photo post to TikTok using mock data.
// Requires the deployed /api/social/media to support ?mock=1.
// Usage: npx tsx api/_local/tiktokMockPost.ts
import './loadEnv.js';
import { buildMockSocialCaption, publishToTikTok } from '../../server/lib/socialPublisher.js';

const base = process.env.TIKTOK_MEDIA_BASE_URL?.replace(/\/+$/, '');
if (!base) throw new Error('TIKTOK_MEDIA_BASE_URL is required');
const today = new Date().toISOString().slice(0, 10);
const imageUrl = `${base}?date=${today}&batch=0&mock=1&v=${Date.now()}`;

const check = await fetch(imageUrl);
if (!check.ok || !check.headers.get('content-type')?.includes('image/jpeg')) {
  throw new Error(`Mock image not served (${check.status}). Deploy first: vercel --prod`);
}
const publishId = await publishToTikTok(buildMockSocialCaption(), [imageUrl]);
console.log(`[tiktok:mock] publish_id=${publishId}`);

