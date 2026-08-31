export class ProviderRateLimitError extends Error {
  readonly provider: string;
  readonly status: number;

  constructor(provider: string, status: number) {
    super(`${provider} rate limited (${status})`);
    this.name = 'ProviderRateLimitError';
    this.provider = provider;
    this.status = status;
  }
}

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
