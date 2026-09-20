import type { VercelRequest, VercelResponse } from '@vercel/node';
import { refreshPayload } from '../server/lib/dataService.js';
import { publishSocialMatches } from '../server/lib/socialPublisher.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  const secret = process.env.SOCIAL_POST_API_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return;
  }

  try {
    const now = new Date();
    const payload = await refreshPayload(now);
    const social = await publishSocialMatches(payload, now, { force: true });
    res.status(200).json({
      ok: true,
      generatedAt: payload.generatedAt,
      source: payload.source,
      rows: payload.rows.length,
      refreshStatus: payload.refreshStatus,
      social,
    });
  } catch (err) {
    console.error('[api/social] failed', err);
    res.status(500).json({ ok: false, error: String(err) });
  }
}
