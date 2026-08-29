const RATE_LIMIT_WAIT_MS = 61_000;

/**
 * Retry any provider request after HTTP 429 using the provider's requested
 * one-minute window plus one second.
 */
export async function fetchWithRateLimit(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  for (;;) {
    const response = await fetch(input, init);
    if (response.status !== 429) return response;

    console.warn(
      `[provider] HTTP 429; waiting ${RATE_LIMIT_WAIT_MS / 1000}s before retrying`,
    );
    await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_WAIT_MS));
  }
}
