import { readFileSync } from 'node:fs';
import { vi } from 'vitest';

/**
 * Real rows from the Deadlock API with the account ID, match IDs and dates replaced.
 * Kept in the API's own order (newest first).
 */
export const sample = JSON.parse(
  readFileSync(new URL('./fixtures/match-history.sample.json', import.meta.url), 'utf8'),
) as Array<Record<string, unknown>>;

/** A stand-in for fetch that always gives the same answer. */
export function fakeFetch(body: unknown, init: ResponseInit = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return vi.fn<typeof fetch>(async () => new Response(text, init));
}
