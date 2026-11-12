// Instagram posting via the Instagram Graph API (Business/Creator account linked to a Facebook Page).
// Needs: INSTAGRAM_USER_ID, INSTAGRAM_ACCESS_TOKEN (instagram_content_publish), and a public JPEG URL.
const GRAPH = `https://graph.facebook.com/${process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0'}`;

export function isInstagramConfigured(): boolean {
  return Boolean(process.env.INSTAGRAM_USER_ID && process.env.INSTAGRAM_ACCESS_TOKEN);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Instagram limits: 2,200 characters and 30 hashtags. */
export function fitInstagramCaption(caption: string): string {
  let count = 0;
  const limited = caption.replace(/#[\p{L}\p{N}_]+/gu, (tag) => (++count > 30 ? '' : tag));
  return limited.length > 2200 ? `${limited.slice(0, 2199)}…` : limited;
}

export async function publishToInstagram(caption: string, imageUrl: string): Promise<string> {
  const userId = process.env.INSTAGRAM_USER_ID?.trim();
  const token = process.env.INSTAGRAM_ACCESS_TOKEN?.trim();
  if (!userId || !token) {
    throw new Error('INSTAGRAM_USER_ID and INSTAGRAM_ACCESS_TOKEN are required');
  }

  // 1) Create the media container (Instagram downloads the JPEG from imageUrl).
  const createResponse = await fetch(`${GRAPH}/${userId}/media`, {
    method: 'POST',
    body: new URLSearchParams({
      image_url: imageUrl,
      caption: fitInstagramCaption(caption),
      access_token: token,
    }),
  });
  if (!createResponse.ok) {
    throw new Error(
      `Instagram container failed (${createResponse.status}): ${await createResponse.text()}`,
    );
  }
  const container = (await createResponse.json()) as { id?: string };
  if (!container.id) throw new Error('Instagram container returned no id');

  // 2) Wait until processing finishes (up to ~60 s).
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const statusResponse = await fetch(
      `${GRAPH}/${container.id}?fields=status_code,status&access_token=${encodeURIComponent(token)}`,
    );
    if (statusResponse.ok) {
      const status = (await statusResponse.json()) as { status_code?: string; status?: string };
      if (status.status_code === 'FINISHED') break;
      if (status.status_code === 'ERROR' || status.status_code === 'EXPIRED') {
        throw new Error(`Instagram container ${status.status_code}: ${status.status || 'unknown'}`);
      }
    }
    await sleep(5000);
  }

  // 3) Publish.
  const publishResponse = await fetch(`${GRAPH}/${userId}/media_publish`, {
    method: 'POST',
    body: new URLSearchParams({ creation_id: container.id, access_token: token }),
  });
  if (!publishResponse.ok) {
    throw new Error(
      `Instagram publish failed (${publishResponse.status}): ${await publishResponse.text()}`,
    );
  }
  const result = (await publishResponse.json()) as { id?: string };
  if (!result.id) throw new Error('Instagram publish returned no post id');
  return result.id;
}

