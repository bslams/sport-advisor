import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getPayload } from './lib/dataService.js';

// GET /api/scan → returns the cached (or freshly built / mock) scan payload.
// Filtering & OR-matching happen client-side so column filters stay instant.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const payload = await getPayload();
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    res.status(200).json(payload);
  } catch (err) {
    console.error('[api/scan] failed', err);
    res.status(500).json({ error: 'Failed to load scan data' });
  }
}

