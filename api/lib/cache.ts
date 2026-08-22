import { Redis } from '@upstash/redis';
import type { ScanPayload } from '../../shared/types';

const CACHE_KEY = 'sport-advisor:scan-payload';

// In-memory fallback so the app works locally without Upstash configured.
let memoryCache: ScanPayload | null = null;

function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token });
}

export async function readPayload(): Promise<ScanPayload | null> {
  const redis = getRedis();
  if (!redis) return memoryCache;
  try {
    const data = await redis.get<ScanPayload>(CACHE_KEY);
    return data ?? null;
  } catch (err) {
    console.error('[cache] read failed, using memory fallback', err);
    return memoryCache;
  }
}

export async function writePayload(payload: ScanPayload): Promise<void> {
  memoryCache = payload;
  const redis = getRedis();
  if (!redis) return;
  try {
    // Keep for 3 days; the daily cron refreshes it every morning.
    await redis.set(CACHE_KEY, payload, { ex: 60 * 60 * 24 * 3 });
  } catch (err) {
    console.error('[cache] write failed (kept in memory)', err);
  }
}

