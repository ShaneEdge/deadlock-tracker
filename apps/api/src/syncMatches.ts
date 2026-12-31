import type { SavedHistory, Store } from './db/store.js';
import { DeadlockApiError, fetchMatchHistory } from './deadlock/client.js';
import type { ClientOptions, DeadlockApiErrorCode } from './deadlock/client.js';

/** Another copy of the server is fetching this player for the first time. */
export class SyncInProgressError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("This player's matches are still being fetched. Try again shortly.");
    this.name = 'SyncInProgressError';
  }
}

const MESSAGES: Record<DeadlockApiErrorCode, string> = {
  RATE_LIMITED: 'The Deadlock API is rate limiting us.',
  UPSTREAM_TIMEOUT: 'The Deadlock API did not answer in time.',
  UPSTREAM_UNAVAILABLE: 'The Deadlock API is not available.',
  UPSTREAM_BAD_DATA: 'The Deadlock API sent data we could not use.',
};

/**
 * Gives a player's saved matches, and first updates them from the Deadlock API if the next
 * sync is allowed. Only throws a Deadlock API error when there is nothing saved to show.
 */
export function createMatchSync(store: Store, clientOptions: ClientOptions = {}) {
  const running = new Map<number, Promise<SavedHistory>>();

  async function syncAndLoad(accountId: number): Promise<SavedHistory> {
    const reservation = await store.reserveSync(accountId);
    if (reservation !== null) {
      try {
        const answer = await fetchMatchHistory(accountId, clientOptions);
        await store.saveAnswer(accountId, reservation, answer);
      } catch (error) {
        if (!(error instanceof DeadlockApiError)) throw error;
        await store.saveFailure(accountId, reservation, error.code, error.retryAfterSeconds);
      }
    }

    const history = await store.loadHistory(accountId);
    if (history.lastUpdatedAt === null && history.matches.length === 0) {
      const { problem, secondsUntilNextUpdate } = history;
      if (problem === null) throw new SyncInProgressError(secondsUntilNextUpdate);
      // The other two problems only happen when there are matches to show.
      if (problem !== 'STALE_COPY' && problem !== 'EMPTY_ANSWER') {
        throw new DeadlockApiError(problem, MESSAGES[problem], secondsUntilNextUpdate);
      }
    }
    return history;
  }

  return (accountId: number): Promise<SavedHistory> => {
    // Requests that arrive while this server is already syncing the player share the result.
    let result = running.get(accountId);
    if (!result) {
      result = syncAndLoad(accountId).finally(() => running.delete(accountId));
      running.set(accountId, result);
    }
    return result;
  };
}
