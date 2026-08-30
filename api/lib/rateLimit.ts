/**
 * Keep the fetch API surface stable without any automatic retry delay.
 * Caller-specific retry/backoff logic remains responsible for any rate-limit
 * handling that is still needed.
 */
export async function fetchWithRateLimit(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  return fetch(input, init);
}
