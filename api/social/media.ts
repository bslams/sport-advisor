import type { VercelRequest, VercelResponse } from '@vercel/node';
import sharp from 'sharp';
import { getPayload } from '../../server/lib/dataService.js';
import {
  renderSocialImage,
  selectTopSocialMatches,
  splitMatchesIntoImages,
  selectSocialMatches,
  MOCK_SOCIAL_MATCHES,
} from '../../server/lib/socialPublisher.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).end();
    return;
  }

  const date = typeof req.query.date === 'string' ? req.query.date : '';
  const batch = Number(req.query.batch);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(batch) || batch < 0) {
    res.status(400).json({ ok: false, error: 'Invalid date or batch' });
    return;
  }

  try {
    if (req.query.mock === '1') {
      const mock = renderSocialImage(MOCK_SOCIAL_MATCHES);
      if (!mock.data) throw new Error('Mock image has no data');
      const jpegMock = await sharp(mock.data)
        .resize({ width: 1080, withoutEnlargement: true })
        .flatten({ background: '#020c1d' })
        .jpeg({ quality: 90 })
        .toBuffer();
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Content-Length', String(jpegMock.length));
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(jpegMock);
      return;
    }
    const payload = await getPayload();
    const now = new Date(`${date}T12:00:00+07:00`);
    const topFive = req.query.selection === 'top5';
    const selection = topFive
      ? selectTopSocialMatches(payload, now)
      : selectSocialMatches(payload, now);
    const batches = topFive
      ? [selection.matches]
      : splitMatchesIntoImages(selection.matches);
    const selected = batches[batch];
    if (!selected) {
      res.status(404).json({ ok: false, error: 'Media batch not found' });
      return;
    }
    const image = renderSocialImage(selected);
    if (!image.data) throw new Error('Generated image has no data');
    // TikTok photo posts accept only JPEG/WebP, max 1080p.
    const jpeg = await sharp(image.data)
      .resize({ width: 1080, withoutEnlargement: true })
      .flatten({ background: '#020c1d' })
      .jpeg({ quality: 90 })
      .toBuffer();
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', String(jpeg.length));
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(jpeg);
  } catch (error) {
    console.error('[api/social/media] failed', error);
    res.status(500).json({ ok: false, error: String(error) });
  }
}
