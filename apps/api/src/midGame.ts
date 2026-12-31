import { measureMidGame, reachedMidGameEnd, summarizeMidGame } from '@deadlock-tracker/metrics';
import type { MidGameMode, RawMatch } from '@deadlock-tracker/metrics';
import type { MidGameAnswer, MidGameProblem, MidGameStore, SavedMidGame } from './db/midGameStore.js';
import type { SavedHistory } from './db/store.js';
import { DeadlockApiError, fetchMatchPlayers } from './deadlock/client.js';
import type { ClientOptions } from './deadlock/client.js';

/** The most matches one player's section uses, and so the most a first visit asks for. */
export const MID_GAME_MATCHES = 100;

/** How long to wait after an answer without a single usable match. */
const NOTHING_USABLE_WAIT_S = 60 * 60;

export interface MidGameView {
  /** Matches that reached 30 minutes, up to the newest 100. */
  matchesChecked: number;
  /** Of those, how many we have no answer about yet. */
  notLoaded: number;
  /** Of those, how many the Deadlock API can't give us, at least for now. */
  withoutData: number;
  /** Why some are not loaded. Null when all are. */
  problem: MidGameProblem | 'IN_PROGRESS' | null;
  retryAfterSeconds: number;
  /** Whether asking again, without `savedOnly`, may bring more matches. */
  canLoadMore: boolean;
  standard: MidGameMode;
  ranked: MidGameMode;
}

/**
 * Gives a player's mid game from saved numbers, and first asks the Deadlock API about matches
 * it has never answered. When that fails, the saved numbers are still given. With `savedOnly`
 * it does not ask, so the page can show what we have while a slow request runs.
 */
export function createMidGame(
  store: MidGameStore,
  getHistory: (accountId: number) => Promise<Pick<SavedHistory, 'matches'>>,
  clientOptions: ClientOptions = {},
) {
  const running = new Map<number, Promise<MidGameView>>();

  async function load(accountId: number, savedOnly: boolean): Promise<MidGameView> {
    const matches = (await getHistory(accountId)).matches
      .map((match): RawMatch => ({ ...match, start_time_s: match.start_time }))
      .filter(reachedMidGameEnd)
      .sort((a, b) => b.start_time_s - a.start_time_s)
      .slice(0, MID_GAME_MATCHES);
    const ids = matches.map((match) => Number(match.match_id));

    let saved = await store.load(accountId, ids);
    if (!savedOnly && toAskFor(ids, saved).length > 0) {
      await update(accountId, ids);
      saved = await store.load(accountId, ids);
    }

    const results = matches.flatMap((match) => {
      const answer = saved.get(Number(match.match_id))?.answer;
      return answer?.status === 'ready' ? [{ match, ...answer.souls }] : [];
    });
    const notLoaded = ids.length - saved.size;
    const turn = notLoaded > 0 ? await store.loadTurn(accountId) : null;
    return {
      matchesChecked: ids.length,
      notLoaded,
      withoutData: saved.size - results.length,
      problem: turn === null ? null : (turn.problem ?? 'IN_PROGRESS'),
      retryAfterSeconds: turn?.secondsUntilNext ?? 0,
      canLoadMore: toAskFor(ids, saved).length > 0,
      ...summarizeMidGame(results),
    };
  }

  async function update(accountId: number, ids: number[]): Promise<void> {
    const reservation = await store.reserve(accountId);
    if (reservation === null) return;
    // Another server may have finished just before we got the turn, so look again.
    const saved = await store.load(accountId, ids);
    const wanted = toAskFor(ids, saved);
    const answers = new Map<number, MidGameAnswer>();
    if (wanted.length > 0) {
      try {
        const { found, damaged } = await fetchMatchPlayers(wanted, clientOptions);
        // Several new matches and not one usable: more likely a fault in the API than matches
        // that are gone, so no match uses up a try. Matches that already had one do, or we
        // would ask for matches that really are gone forever.
        const hasNew = wanted.some((id) => !saved.has(id));
        if (wanted.length > 1 && hasNew && !wanted.some((id) => found.has(id))) {
          const problem = damaged > 0 ? 'UPSTREAM_BAD_DATA' : 'EMPTY_ANSWER';
          await store.saveFailure(accountId, reservation, problem, NOTHING_USABLE_WAIT_S);
          return;
        }
        for (const id of wanted) {
          const players = found.get(id);
          const souls = players ? measureMidGame(players, accountId) : null;
          answers.set(
            id,
            souls ? { status: 'ready', souls } : { status: players ? 'unusable' : 'missing' },
          );
        }
      } catch (error) {
        if (!(error instanceof DeadlockApiError)) throw error;
        await store.saveFailure(accountId, reservation, error.code, error.retryAfterSeconds);
        return;
      }
    }
    await store.saveAnswers(accountId, reservation, answers);
  }

  return (accountId: number, { savedOnly = false } = {}): Promise<MidGameView> => {
    if (savedOnly) return load(accountId, true);
    // Requests that arrive while this server is already working on the player share the result.
    let result = running.get(accountId);
    if (!result) {
      result = load(accountId, false).finally(() => running.delete(accountId));
      running.set(accountId, result);
    }
    return result;
  };
}

export type GetMidGame = ReturnType<typeof createMidGame>;

function toAskFor(ids: number[], saved: ReadonlyMap<number, SavedMidGame>): number[] {
  return ids.filter((id) => saved.get(id)?.canTryAgain ?? true);
}
