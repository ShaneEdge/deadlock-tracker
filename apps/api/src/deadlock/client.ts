import { apiMatchSchema } from './schema.js';
import type { ApiMatch } from './schema.js';

const BASE_URL = 'https://api.deadlock-api.com';
const DEFAULT_TIMEOUT_MS = 10_000;

export type DeadlockApiErrorCode =
  | 'RATE_LIMITED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_UNAVAILABLE'
  | 'UPSTREAM_BAD_DATA';

/** The message is safe to show to users. Technical detail belongs in `cause`. */
export class DeadlockApiError extends Error {
  constructor(
    readonly code: DeadlockApiErrorCode,
    message: string,
    readonly retryAfterSeconds: number | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'DeadlockApiError';
  }
}

export interface FetchedHistory {
  matches: ApiMatch[];
  /** How many matches were dropped because they failed validation. */
  skippedInvalid: number;
  /** True when the API was rate limited and sent its stored copy instead. */
  stale: boolean;
}

export interface ClientOptions {
  /** Replaceable so tests never touch the network. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Fetches a player's match history. Never sends `force_refetch` (limited to 1 per hour)
 * and never retries, because retrying makes rate limiting worse.
 */
export async function fetchMatchHistory(
  accountId: number,
  { fetch: fetchFn = fetch, timeoutMs = DEFAULT_TIMEOUT_MS }: ClientOptions = {},
): Promise<FetchedHistory> {
  const url = `${BASE_URL}/v1/players/${accountId}/match-history`;

  let response: Response;
  let text: string;
  try {
    // The signal covers reading the body too, not just waiting for the first byte.
    response = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    text = await response.text();
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new DeadlockApiError(
        'UPSTREAM_TIMEOUT',
        `The Deadlock API did not answer within ${timeoutMs / 1000} seconds.`,
        null,
        { cause },
      );
    }
    throw new DeadlockApiError(
      'UPSTREAM_UNAVAILABLE',
      'Could not reach the Deadlock API.',
      null,
      { cause },
    );
  }

  if (response.status === 429) {
    // The API documents that a 429 can still carry the stored match list.
    const stored = parseMatches(text);
    if (stored !== null && stored.matches.length > 0) return { ...stored, stale: true };

    const wait = parseRetryAfter(response.headers.get('retry-after'));
    throw new DeadlockApiError(
      'RATE_LIMITED',
      wait === null
        ? 'The Deadlock API is rate limiting us. Try again later.'
        : `The Deadlock API is rate limiting us. Try again in ${wait} seconds.`,
      wait,
    );
  }

  if (!response.ok) {
    throw new DeadlockApiError(
      'UPSTREAM_UNAVAILABLE',
      `The Deadlock API returned an error (HTTP ${response.status}).`,
    );
  }

  const parsed = parseMatches(text);
  if (parsed === null) {
    throw new DeadlockApiError(
      'UPSTREAM_BAD_DATA',
      'The Deadlock API sent something that is not a list of matches.',
    );
  }
  if (parsed.matches.length === 0 && parsed.skippedInvalid > 0) {
    throw new DeadlockApiError(
      'UPSTREAM_BAD_DATA',
      `None of the ${parsed.skippedInvalid} matches from the Deadlock API were in the expected format.`,
    );
  }
  return { ...parsed, stale: false };
}

/** Returns null when the text is not a JSON list. */
function parseMatches(text: string): Omit<FetchedHistory, 'stale'> | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(body)) return null;

  const matches: ApiMatch[] = [];
  let skippedInvalid = 0;
  for (const row of body) {
    const result = apiMatchSchema.safeParse(row);
    if (result.success) matches.push(result.data);
    else skippedInvalid += 1;
  }
  return { matches, skippedInvalid };
}

/** Retry-After is either a number of seconds or a date. */
function parseRetryAfter(header: string | null): number | null {
  if (header === null) return null;
  if (/^\d+$/.test(header)) return Number(header);
  const date = Date.parse(header);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}
