import type { VercelRequest, VercelResponse } from '@vercel/node';
import { resetDailyRefreshStatus } from '../server/lib/dataService.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const configuredSecret = process.env.RESET_REFRESH_SECRET;
  if (configuredSecret && req.headers.authorization !== `Bearer ${configuredSecret}`) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  try {
    const payload = await resetDailyRefreshStatus(new Date());
    res.status(200).json({
      ok: true,
      generatedAt: payload.generatedAt,
      rows: payload.rows.length,
      message: 'Daily refresh status reset; cached matches and history preserved.',
    });
  } catch (err) {
    console.error('[api/reset-refresh] failed', err);
    res.status(500).json({ error: 'Failed to reset refresh status' });
  }
}
