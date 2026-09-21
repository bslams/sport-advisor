import { Redis } from '@upstash/redis';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const TOKEN_KEY = 'sport-advisor:tiktok-token';
const TOKEN_FILE =
  process.env.LOCAL_TIKTOK_TOKEN_FILE ||
  join(process.cwd(), '.cache', 'tiktok-token.json');
const REFRESH_BUFFER_MS = 5 * 60 * 1000;

interface TikTokToken {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  refreshExpiresAt?: number;
}

function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? new Redis({ url, token }) : null;
}

function parse(value: unknown): TikTokToken | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<TikTokToken>;
  return typeof item.accessToken === 'string' &&
    typeof item.refreshToken === 'string' &&
    typeof item.expiresAt === 'number'
    ? (item as TikTokToken)
    : null;
}

async function readStoredToken(): Promise<TikTokToken | null> {
  const redis = getRedis();
  if (redis) {
    try {
      const value = parse(await redis.get<TikTokToken>(TOKEN_KEY));
      if (value) return value;
    } catch (error) {
      console.error('[tiktok-auth] Redis read failed, using file fallback', error);
    }
  }
  try {
    if (!existsSync(TOKEN_FILE)) return null;
    return parse(JSON.parse(readFileSync(TOKEN_FILE, 'utf8')));
  } catch (error) {
    console.error('[tiktok-auth] token file read failed', error);
    return null;
  }
}

async function writeStoredToken(value: TikTokToken): Promise<void> {
  const redis = getRedis();
  if (redis) {
    try {
      await redis.set(TOKEN_KEY, value);
      return;
    } catch (error) {
      console.error('[tiktok-auth] Redis write failed, using file fallback', error);
    }
  }
  try {
    mkdirSync(dirname(TOKEN_FILE), { recursive: true });
    writeFileSync(TOKEN_FILE, JSON.stringify(value), 'utf8');
  } catch (error) {
    console.error('[tiktok-auth] token file write failed', error);
  }
}

function environmentToken(): TikTokToken | null {
  const accessToken = process.env.TIKTOK_ACCESS_TOKEN?.trim();
  const refreshToken = process.env.TIKTOK_REFRESH_TOKEN?.trim();
  const configuredExpiry = Number(process.env.TIKTOK_ACCESS_TOKEN_EXPIRES_AT);
  const expiresAt = Number.isFinite(configuredExpiry) ? configuredExpiry : 0;
  if (!accessToken || !refreshToken) return null;
  return { accessToken, refreshToken, expiresAt };
}

export async function getTikTokAccessToken(): Promise<string> {
  const current = (await readStoredToken()) || environmentToken();
  if (!current) {
    throw new Error(
      'TikTok OAuth is not configured; set TIKTOK_ACCESS_TOKEN and TIKTOK_REFRESH_TOKEN',
    );
  }
  if (current.expiresAt > Date.now() + REFRESH_BUFFER_MS) return current.accessToken;

  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
  if (!clientKey || !clientSecret) {
    throw new Error(
      'TikTok access token expired; TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are required for refresh',
    );
  }
  if (
    current.refreshExpiresAt &&
    current.refreshExpiresAt <= Date.now() + REFRESH_BUFFER_MS
  ) {
    throw new Error('TikTok refresh token expired; authorize the TikTok account again');
  }

  const body = new URLSearchParams({
    client_key: clientKey,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: current.refreshToken,
  });
  const response = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cache-Control': 'no-cache',
    },
    body,
  });
  if (!response.ok) {
    throw new Error(`TikTok token refresh failed (${response.status}): ${await response.text()}`);
  }
  const result = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    refresh_expires_in?: number;
  };
  if (
    !result.access_token ||
    !result.refresh_token ||
    !Number.isFinite(result.expires_in)
  ) {
    throw new Error('TikTok token refresh returned incomplete token data');
  }
  const refreshed: TikTokToken = {
    accessToken: result.access_token,
    refreshToken: result.refresh_token,
    expiresAt: Date.now() + result.expires_in * 1000,
    refreshExpiresAt: Number.isFinite(result.refresh_expires_in)
      ? Date.now() + result.refresh_expires_in! * 1000
      : current.refreshExpiresAt,
  };
  await writeStoredToken(refreshed);
  return refreshed.accessToken;
}
