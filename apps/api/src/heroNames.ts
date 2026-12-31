import { fetchHeroNames } from './deadlock/client.js';
import type { ClientOptions } from './deadlock/client.js';

const KEEP_MS = 60 * 60 * 1000;
const WAIT_AFTER_FAILURE_MS = 60 * 1000;
/** Shorter than usual: matches should not wait long for something optional. */
const TIMEOUT_MS = 5_000;

/**
 * Keeps hero names in memory, because the full list is over 1 MB and rarely changes.
 *
 * Never throws. Names are an extra, so a failure gives the last names we had (or none)
 * and we leave the API alone for a minute.
 */
export function createHeroNames(options: ClientOptions): () => Promise<Map<number, string>> {
  let names = new Map<number, string>();
  let refreshAfter = 0;
  let loading: Promise<void> | null = null;

  async function refresh() {
    try {
      const latest = await fetchHeroNames({ timeoutMs: TIMEOUT_MS, ...options });
      if (latest.size === 0) throw new Error('the list was empty');
      names = latest;
      refreshAfter = Date.now() + KEEP_MS;
    } catch (error) {
      console.warn('Could not load hero names:', error instanceof Error ? error.message : error);
      refreshAfter = Date.now() + WAIT_AFTER_FAILURE_MS;
    }
  }

  return async () => {
    if (loading === null && Date.now() >= refreshAfter) {
      loading = refresh().finally(() => {
        loading = null;
      });
    }
    // Every match in a list asks at once; they all wait for the same request.
    if (loading !== null) await loading;
    return names;
  };
}
