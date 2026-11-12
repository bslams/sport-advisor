import { Redis } from '@upstash/redis';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Single key = only the LATEST post is kept; each new post overwrites it.
const SOCIAL_POST_STATUS_KEY = 'sport-advisor:social-post-status';
const SOCIAL_POST_STATUS_FILE =
  process.env.LOCAL_SOCIAL_POST_STATUS_FILE ||
  join(process.cwd(), '.cache', 'social-post-status.json');

export interface SocialPostDetails {
  window?: string;
  fixtures?: number;
  facebookPostId?: string;
  tiktokPostId?: string;
  xPostId?: string;
  threadsPostId?: string;
  instagramPostId?: string;
  caption?: string;
}

interface SocialPostStatus extends SocialPostDetails {
  date: string;
  postedAt: string;
}

let memoryStatus: SocialPostStatus | null = null;

function parseStatus(value: unknown): SocialPostStatus | null {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof (value as { date?: unknown }).date !== 'string' ||
    typeof (value as { postedAt?: unknown }).postedAt !== 'string'
  ) {
    return null;
  }
  return value as SocialPostStatus;
}

function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? new Redis({ url, token }) : null;
}

function readFileStatus(): SocialPostStatus | null {
  try {
    if (!existsSync(SOCIAL_POST_STATUS_FILE)) return null;
    return parseStatus(
      JSON.parse(readFileSync(SOCIAL_POST_STATUS_FILE, 'utf8')),
    );
  } catch (err) {
    console.error('[social-status] file read failed', err);
    return null;
  }
}

function writeFileStatus(status: SocialPostStatus): void {
  try {
    const directory = dirname(SOCIAL_POST_STATUS_FILE);
    if (!existsSync(directory)) mkdirSync(directory, { recursive: true });
    writeFileSync(SOCIAL_POST_STATUS_FILE, JSON.stringify(status), 'utf8');
  } catch (err) {
    console.error('[social-status] file write failed', err);
  }
}

export async function hasSocialPostForDate(date: string): Promise<boolean> {
  const redis = getRedis();
  if (redis) {
    try {
      const status = parseStatus(
        await redis.get<SocialPostStatus>(SOCIAL_POST_STATUS_KEY),
      );
      if (status?.date === date) return true;
    } catch (err) {
      console.error('[social-status] Redis read failed, using file fallback', err);
    }
  }

  const status = memoryStatus ?? readFileStatus();
  return status?.date === date;
}

export async function getLatestSocialPost(): Promise<SocialPostStatus | null> {
  const redis = getRedis();
  if (redis) {
    try {
      const status = parseStatus(await redis.get(SOCIAL_POST_STATUS_KEY));
      if (status) return status;
    } catch (err) {
      console.error('[social-status] Redis read failed, using file fallback', err);
    }
  }
  return memoryStatus ?? readFileStatus();
}

export async function markSocialPosted(
  date: string,
  postedAt = new Date(),
  details: SocialPostDetails = {},
): Promise<void> {
  const status: SocialPostStatus = {
    date,
    postedAt: postedAt.toISOString(),
    ...details,
  };
  memoryStatus = status;

  const redis = getRedis();
  if (redis) {
    try {
      // Overwrites the previous record, so only the latest post remains.
      await redis.set(SOCIAL_POST_STATUS_KEY, status);
      return;
    } catch (err) {
      console.error('[social-status] Redis write failed, using file fallback', err);
    }
  }
  writeFileStatus(status);
}
