import { randomBytes } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';

const DEFAULT_REDIRECT_URI =
  'https://sport-advisor.vercel.app/api/tiktok/oauth/callback';
const STATE_COOKIE = 'sport_advisor_tiktok_oauth_state';
const STATE_MAX_AGE_SECONDS = 600;

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const redirectUri =
    process.env.TIKTOK_OAUTH_REDIRECT_URI?.trim() || DEFAULT_REDIRECT_URI;
  if (!clientKey) {
    res.status(500).json({ error: 'TIKTOK_CLIENT_KEY is not configured' });
    return;
  }

  const state = randomBytes(32).toString('hex');
  const authorizeUrl = new URL('https://www.tiktok.com/v2/auth/authorize/');
  authorizeUrl.search = new URLSearchParams({
    client_key: clientKey,
    response_type: 'code',
    scope: 'video.publish',
    redirect_uri: redirectUri,
    state,
  }).toString();

  res.setHeader(
    'Set-Cookie',
    `${STATE_COOKIE}=${state}; Max-Age=${STATE_MAX_AGE_SECONDS}; Path=/api/tiktok/oauth; HttpOnly; Secure; SameSite=Lax`,
  );
  res.redirect(302, authorizeUrl.toString());
}
