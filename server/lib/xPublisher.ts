import { createHmac, randomBytes } from 'node:crypto';

// X (Twitter) posting with OAuth 1.0a user context.
// Needs: X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_TOKEN_SECRET.

function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function credentials() {
  const apiKey = process.env.X_API_KEY?.trim();
  const apiSecret = process.env.X_API_SECRET?.trim();
  const accessToken = process.env.X_ACCESS_TOKEN?.trim();
  const accessSecret = process.env.X_ACCESS_TOKEN_SECRET?.trim();
  if (!apiKey || !apiSecret || !accessToken || !accessSecret) {
    throw new Error(
      'X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN and X_ACCESS_TOKEN_SECRET are required',
    );
  }
  return { apiKey, apiSecret, accessToken, accessSecret };
}

export function isXConfigured(): boolean {
  return Boolean(
    process.env.X_API_KEY &&
      process.env.X_API_SECRET &&
      process.env.X_ACCESS_TOKEN &&
      process.env.X_ACCESS_TOKEN_SECRET,
  );
}

// JSON and multipart bodies are not part of the OAuth 1.0a signature.
function authHeader(method: string, url: string): string {
  const { apiKey, apiSecret, accessToken, accessSecret } = credentials();
  const oauth: Record<string, string> = {
    oauth_consumer_key: apiKey,
    oauth_nonce: randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: accessToken,
    oauth_version: '1.0',
  };
  const parsed = new URL(url);
  const params: Array<[string, string]> = [
    ...Object.entries(oauth),
    ...[...parsed.searchParams.entries()],
  ]
    .map(([key, value]) => [percentEncode(key), percentEncode(value)] as [string, string])
    .sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  const baseUrl = `${parsed.origin}${parsed.pathname}`;
  const baseString = [
    method.toUpperCase(),
    percentEncode(baseUrl),
    percentEncode(params.map(([key, value]) => `${key}=${value}`).join('&')),
  ].join('&');
  const signingKey = `${percentEncode(apiSecret)}&${percentEncode(accessSecret)}`;
  oauth.oauth_signature = createHmac('sha1', signingKey).update(baseString).digest('base64');
  return `OAuth ${Object.entries(oauth)
    .map(([key, value]) => `${percentEncode(key)}="${percentEncode(value)}"`)
    .join(', ')}`;
}

async function uploadImage(image: Buffer, contentType: string): Promise<string> {
  const url = 'https://api.x.com/2/media/upload';
  const form = new FormData();
  form.set('media', new Blob([image], { type: contentType }), 'sport-advisor.png');
  form.set('media_category', 'tweet_image');
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: authHeader('POST', url) },
    body: form,
  });
  if (!response.ok) {
    throw new Error(`X media upload failed (${response.status}): ${await response.text()}`);
  }
  const result = (await response.json()) as {
    data?: { id?: string };
    media_id_string?: string;
  };
  const mediaId = result.data?.id || result.media_id_string;
  if (!mediaId) throw new Error('X media upload returned no media id');
  return mediaId;
}

export async function publishToX(
  text: string,
  image: { data?: Buffer; contentType?: string },
): Promise<string> {
  if (!image.data) throw new Error('X post needs generated image data');
  const mediaId = await uploadImage(image.data, image.contentType || 'image/png');
  const url = 'https://api.x.com/2/tweets';
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: authHeader('POST', url),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text, media: { media_ids: [mediaId] } }),
  });
  if (!response.ok) {
    throw new Error(`X post failed (${response.status}): ${await response.text()}`);
  }
  const result = (await response.json()) as { data?: { id?: string } };
  if (!result.data?.id) throw new Error('X post returned no tweet id');
  return result.data.id;
}

