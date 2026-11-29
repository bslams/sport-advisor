import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getPayload } from '../server/lib/dataService.js';
import { encodeScanPayload } from '../shared/payloadCodec.js';

// GET /api/scan → returns the cached (or freshly built / mock) scan payload.
// Filtering & OR-matching happen client-side so column filters stay instant.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const payload = await getPayload();
    // Cache at Vercel's CDN so most visits never touch Redis. Data changes
    // once a day: a response is fresh for 5 minutes, then served stale (still
    // instant) for up to a day while the CDN refetches it in the background.
    // Only successful responses are cached; errors below stay uncached.
    // The CDN only caches responses under 10 MB, hence the compact encoding
    // (src/lib/useScanData.ts decodes it back to the same payload).
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=86400');
    res.status(200).json(encodeScanPayload(payload));
  } catch (err) {
    console.error('[api/scan] failed', err);
    res.status(500).json({ error: 'Failed to load scan data' });
  }
}
