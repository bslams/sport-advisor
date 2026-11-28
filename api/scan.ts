import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getPayload } from '../server/lib/dataService.js';

// GET /api/scan → returns the cached (or freshly built / mock) scan payload.
// Filtering & OR-matching happen client-side so column filters stay instant.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const payload = await getPayload();
    // Cache at Vercel's CDN so most visits never touch Redis. Data changes
    // once a day, so a fresh refresh shows up within ~5 minutes at most.
    // Only successful responses are cached; errors below stay uncached.
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=60');
    res.status(200).json(payload);
  } catch (err) {
    console.error('[api/scan] failed', err);
    res.status(500).json({ error: 'Failed to load scan data' });
  }
}
