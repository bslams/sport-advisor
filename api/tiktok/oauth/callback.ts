import type { VercelRequest, VercelResponse } from '@vercel/node';

const DEFAULT_REDIRECT_URI =
  'https://sport-advisor.vercel.app/api/tiktok/oauth/callback';
const STATE_COOKIE = 'sport_advisor_tiktok_oauth_state';

function cookieValue(cookieHeader: string | undefined, name: string): string | null {
  const entry = cookieHeader
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : null;
}

function queryValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const error = queryValue(req.query.error);
  if (error) {
    res.status(400).json({
      error,
      errorDescription: queryValue(req.query.error_description),
    });
    return;
  }

  const code = queryValue(req.query.code);
  const returnedState = queryValue(req.query.state);
  const expectedState = cookieValue(req.headers.cookie, STATE_COOKIE);
  if (!code || !returnedState || !expectedState || returnedState !== expectedState) {
    res.status(400).json({ error: 'Invalid or expired TikTok OAuth state/code' });
    return;
  }

  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
  const redirectUri =
    process.env.TIKTOK_OAUTH_REDIRECT_URI?.trim() || DEFAULT_REDIRECT_URI;
  if (!clientKey || !clientSecret) {
    res.status(500).json({
      error: 'TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are required',
    });
    return;
  }

  try {
    const tokenResponse = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Cache-Control': 'no-cache',
      },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
    });
    const body = (await tokenResponse.json()) as Record<string, unknown>;
    if (!tokenResponse.ok) {
      console.error('[api/tiktok/oauth/callback] token exchange failed', body);
      res.status(502).json({ error: 'TikTok token exchange failed', details: body });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Set-Cookie', `${STATE_COOKIE}=; Max-Age=0; Path=/api/tiktok/oauth; HttpOnly; Secure; SameSite=Lax`);
    res.status(200).json({
      message:
        'Authorization successful. Copy access_token and refresh_token into GitHub Actions secrets.',
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      expires_in: body.expires_in,
      refresh_expires_in: body.refresh_expires_in,
      open_id: body.open_id,
      scope: body.scope,
    });
  } catch (exchangeError) {
    console.error('[api/tiktok/oauth/callback] request failed', exchangeError);
    res.status(502).json({ error: 'Unable to contact TikTok token service' });
  }
}
