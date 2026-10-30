// Threads posting via the Threads Graph API.
// Needs: THREADS_USER_ID, THREADS_ACCESS_TOKEN, and a public image URL.
const GRAPH = 'https://graph.threads.net/v1.0';

export function isThreadsConfigured(): boolean {
  return Boolean(process.env.THREADS_USER_ID && process.env.THREADS_ACCESS_TOKEN);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function publishToThreads(text: string, imageUrl: string): Promise<string> {
  const userId = process.env.THREADS_USER_ID?.trim();
  const token = process.env.THREADS_ACCESS_TOKEN?.trim();
  if (!userId || !token) {
    throw new Error('THREADS_USER_ID and THREADS_ACCESS_TOKEN are required');
  }

  // 1) Create the media container (Threads downloads the image from imageUrl).
  const createResponse = await fetch(`${GRAPH}/${userId}/threads`, {
    method: 'POST',
    body: new URLSearchParams({
      media_type: 'IMAGE',
      image_url: imageUrl,
      text,
      access_token: token,
    }),
  });
  if (!createResponse.ok) {
    throw new Error(
      `Threads container failed (${createResponse.status}): ${await createResponse.text()}`,
    );
  }
  const container = (await createResponse.json()) as { id?: string };
  if (!container.id) throw new Error('Threads container returned no id');

  // 2) Wait until Threads has processed the image (up to ~60 s).
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const statusResponse = await fetch(
      `${GRAPH}/${container.id}?fields=status,error_message&access_token=${encodeURIComponent(token)}`,
    );
    if (statusResponse.ok) {
      const status = (await statusResponse.json()) as {
        status?: string;
        error_message?: string;
      };
      if (status.status === 'FINISHED') break;
      if (status.status === 'ERROR' || status.status === 'EXPIRED') {
        throw new Error(
          `Threads container ${status.status}: ${status.error_message || 'unknown'}`,
        );
      }
    }
    await sleep(5000);
  }

  // 3) Publish.
  const publishResponse = await fetch(`${GRAPH}/${userId}/threads_publish`, {
    method: 'POST',
    body: new URLSearchParams({ creation_id: container.id, access_token: token }),
  });
  if (!publishResponse.ok) {
    throw new Error(
      `Threads publish failed (${publishResponse.status}): ${await publishResponse.text()}`,
    );
  }
  const result = (await publishResponse.json()) as { id?: string };
  if (!result.id) throw new Error('Threads publish returned no post id');
  return result.id;
}

