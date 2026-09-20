import type { VercelRequest, VercelResponse } from '@vercel/node';
import { refreshPayload } from '../../server/lib/dataService.js';
import { sendDailyEmail } from '../../server/lib/email.js';

// Triggered once per day by Vercel Cron (see vercel.json) at 23:00 UTC = 06:00
// Asia/Bangkok. Refreshes the cache, then emails today/tomorrow highlights.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Protect the endpoint: Vercel Cron sends the CRON_SECRET as a bearer token.
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers['authorization'];
    if (auth !== `Bearer ${secret}`) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
  }

  try {
    const now = new Date();
    const payload = await refreshPayload(now);
    const emailResult = await sendDailyEmail(payload, now);
    res.status(200).json({
      ok: true,
      generatedAt: payload.generatedAt,
      source: payload.source,
      rows: payload.rows.length,
      email: emailResult,
    });
  } catch (err) {
    console.error('[api/cron/daily] failed', err);
    res.status(500).json({ ok: false, error: String(err) });
  }
}
