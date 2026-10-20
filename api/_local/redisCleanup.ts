import './loadEnv';
import { Redis } from '@upstash/redis';

const REDIS_KEYS_TO_DELETE = new Set([
  'sport-advisor:scan-payload',
  'sport-advisor:cache-version',
  'sport-advisor:tsdb-events-cache',
  'sport-advisor:normalized-match-cache',
  'sport-advisor:normalized-match-cache-version',
  'sport-advisor:tiktok-token',
  'sport-advisor:social-post-status',
]);

const REDIS_PREFIXES_TO_DELETE = ['sport-advisor:'];

async function main(): Promise<void> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    throw new Error('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be set.');
  }

  const redis = new Redis({ url, token });

  try {
    await redis.ping();
  } catch (error) {
    console.error('[redis:cleanup] Redis is currently refusing writes. This usually means the plan is at its fixed limit.');
    console.error(error);
    process.exit(1);
  }

  const allKeys = await redis.keys('*');
  const keysToDelete = new Set<string>();

  for (const key of allKeys) {
    if (REDIS_KEYS_TO_DELETE.has(key)) {
      keysToDelete.add(key);
      continue;
    }
    if (REDIS_PREFIXES_TO_DELETE.some((prefix) => key.startsWith(prefix))) {
      keysToDelete.add(key);
    }
  }

  if (keysToDelete.size === 0) {
    console.log('[redis:cleanup] No project cache keys matched for deletion.');
    return;
  }

  console.log(`[redis:cleanup] Deleting ${keysToDelete.size} keys...`);

  const keys = [...keysToDelete];
  if (keys.length <= 1000) {
    await redis.del(...keys);
    console.log('[redis:cleanup] Done.');
    return;
  }

  for (let i = 0; i < keys.length; i += 1000) {
    await redis.del(...keys.slice(i, i + 1000));
  }

  console.log('[redis:cleanup] Done.');
}

try {
  await main();
} catch (error) {
  console.error('[redis:cleanup] failed');
  console.error(error);
  process.exit(1);
}
