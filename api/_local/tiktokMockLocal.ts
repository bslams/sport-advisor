// Fully local TikTok test: renders the mock image, turns it into a short MP4
// with ffmpeg, and uploads it directly (FILE_UPLOAD) — no deploy needed.
// Usage (bash): NODE_OPTIONS=--use-system-ca npx tsx api/_local/tiktokMockLocal.ts
import './loadEnv.js';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MOCK_SOCIAL_MATCHES,
  buildMockSocialCaption,
  renderSocialImage,
} from '../../server/lib/socialPublisher.js';
import { getTikTokAccessToken } from '../../server/lib/tiktokAuth.js';

const ffmpeg = join(process.cwd(), 'tiktok-audit', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
const dir = mkdtempSync(join(tmpdir(), 'tiktok-mock-'));
const png = join(dir, 'post.png');
const mp4 = join(dir, 'post.mp4');

writeFileSync(png, renderSocialImage(MOCK_SOCIAL_MATCHES).data!);
execFileSync(ffmpeg, [
  '-y', '-loop', '1', '-i', png, '-t', '6', '-r', '30',
  '-vf', 'scale=1080:-2,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x020c1d',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4,
], { stdio: 'ignore' });
const video = readFileSync(mp4);
console.log(`[tiktok:local] video ready ${mp4} (${video.length} bytes)`);

const token = await getTikTokAccessToken();
if (!token) throw new Error('No TikTok access token');
const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' };

const creator = (await (await fetch(
  'https://open.tiktokapis.com/v2/post/publish/creator_info/query/',
  { method: 'POST', headers: auth },
)).json()) as { data?: { privacy_level_options?: string[] } };
console.log('[tiktok:local] allowed privacy:', creator.data?.privacy_level_options);

const init = async (privacy: string) =>
  fetch('https://open.tiktokapis.com/v2/post/publish/video/init/', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      post_info: { title: buildMockSocialCaption().slice(0, 2200), privacy_level: privacy },
      source_info: {
        source: 'FILE_UPLOAD',
        video_size: video.length,
        chunk_size: video.length,
        total_chunk_count: 1,
      },
    }),
  });

const wanted = process.env.TIKTOK_PRIVACY_LEVEL?.trim() || 'PUBLIC_TO_EVERYONE';
let res = await init(wanted);
let text = await res.text();
if (!res.ok && text.includes('unaudited_client_can_only_post_to_private_accounts')) {
  console.warn(`[tiktok:local] ${wanted} refused (app not audited) — retrying as SELF_ONLY`);
  res = await init('SELF_ONLY');
  text = await res.text();
}
if (!res.ok) throw new Error(`init failed (${res.status}): ${text}`);
const { data } = JSON.parse(text) as { data: { publish_id: string; upload_url: string } };

const upload = await fetch(data.upload_url, {
  method: 'PUT',
  headers: {
    'Content-Type': 'video/mp4',
    'Content-Range': `bytes 0-${video.length - 1}/${video.length}`,
  },
  body: video,
});
if (!upload.ok) throw new Error(`upload failed (${upload.status}): ${await upload.text()}`);
console.log(`[tiktok:local] uploaded, publish_id=${data.publish_id}`);

