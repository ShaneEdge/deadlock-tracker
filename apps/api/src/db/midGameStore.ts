import type { MidGameSouls } from '@deadlock-tracker/metrics';
import type { DeadlockApiErrorCode } from '../deadlock/client.js';
import type { Database, Query } from './database.js';
import { waitAfterFailure } from './store.js';
import type { Reservation } from './store.js';

/** What the Deadlock API's answer meant for one match. */
export type MidGameAnswer =
  | { status: 'ready'; souls: MidGameSouls }
  /** The match arrived, but can never be measured. */
  | { status: 'unusable' }
  /** Not in the answer, or damaged. Worth asking again. */
  | { status: 'missing' };

export interface SavedMidGame {
  answer: MidGameAnswer;
  /** A missing match whose next try has come. */
  canTryAgain: boolean;
}

/** EMPTY_ANSWER: the API sent none of the matches we asked for. */
export type MidGameProblem = DeadlockApiErrorCode | 'EMPTY_ANSWER';

export interface MidGameTurn {
  /** Why the last request failed. Null when it worked, or while one is running. */
  problem: MidGameProblem | null;
  secondsUntilNext: number;
}

/** All the SQL about mid games. Its reservation is separate from the one for the match list. */
export function createMidGameStore(db: Database) {
  return {
    /** By match ID. A match we never got an answer about is not in the result. */
    async load(accountId: number, matchIds: number[]): Promise<Map<number, SavedMidGame>> {
      const rows = await db.query(
        `SELECT match_id, status, own_souls, enemy_souls_total,
           status = 'missing' AND next_try_at IS NOT NULL AND next_try_at <= now() AS can_try_again
         FROM mid_game WHERE account_id = $1 AND match_id = ANY ($2::bigint[])`,
        [accountId, matchIds],
      );
      return new Map(
        rows.map((row) => [
          Number(row.match_id),
          {
            answer:
              row.status === 'ready'
                ? {
                    status: 'ready',
                    souls: { own: Number(row.own_souls), enemyTotal: Number(row.enemy_souls_total) },
                  }
                : { status: row.status as 'unusable' | 'missing' },
            canTryAgain: row.can_try_again === true,
          },
        ]),
      );
    },

    /** Takes the player's turn for 1 minute. Null when nobody may ask yet. One statement, so only one wins. */
    async reserve(accountId: number): Promise<Reservation | null> {
      const [row] = await db.query(
        `UPDATE players SET next_mid_game_at = now() + interval '1 minute', mid_game_problem = NULL
         WHERE account_id = $1 AND (next_mid_game_at IS NULL OR next_mid_game_at <= now())
         RETURNING next_mid_game_at::text AS reservation`,
        [accountId],
      );
      return row ? String(row.reservation) : null;
    },

    /** Saves the answers and ends the turn. Does nothing if another request has taken over. */
    saveAnswers(
      accountId: number,
      reservation: Reservation,
      answers: ReadonlyMap<number, MidGameAnswer>,
    ): Promise<void> {
      return db.transaction(async (query) => {
        if (!(await holdsReservation(query, accountId, reservation))) return;
        const rows = [...answers].map(([matchId, answer]) => ({
          match_id: matchId,
          status: answer.status,
          own_souls: answer.status === 'ready' ? answer.souls.own : null,
          enemy_souls_total: answer.status === 'ready' ? answer.souls.enemyTotal : null,
        }));
        // A missing match is tried again after 1 hour, then after 1 day, then never.
        await query(
          `INSERT INTO mid_game
             (account_id, match_id, status, own_souls, enemy_souls_total, tries, next_try_at)
           SELECT $1, match_id, status, own_souls, enemy_souls_total, 1,
             CASE WHEN status = 'missing' THEN now() + interval '1 hour' END
           FROM jsonb_populate_recordset(NULL::mid_game, $2::jsonb)
           ON CONFLICT (account_id, match_id) DO UPDATE SET
             status = EXCLUDED.status,
             own_souls = EXCLUDED.own_souls,
             enemy_souls_total = EXCLUDED.enemy_souls_total,
             tries = mid_game.tries + 1,
             next_try_at = CASE WHEN EXCLUDED.status = 'missing' AND mid_game.tries = 1
               THEN now() + interval '1 day' END
           WHERE mid_game.status = 'missing'`,
          [accountId, JSON.stringify(rows)],
        );
        await query('UPDATE players SET next_mid_game_at = NULL WHERE account_id = $1', [accountId]);
      });
    },

    /** Makes the next request wait. No match uses up a try. */
    saveFailure(
      accountId: number,
      reservation: Reservation,
      problem: MidGameProblem,
      retryAfterSeconds: number | null,
    ): Promise<void> {
      return db.transaction(async (query) => {
        if (!(await holdsReservation(query, accountId, reservation))) return;
        await query(
          `UPDATE players SET mid_game_problem = $2,
             next_mid_game_at = now() + make_interval(secs => $3)
           WHERE account_id = $1`,
          [accountId, problem, waitAfterFailure(retryAfterSeconds)],
        );
      });
    },

    async loadTurn(accountId: number): Promise<MidGameTurn> {
      const [row] = await db.query(
        `SELECT mid_game_problem,
           greatest(0, ceil(extract(epoch FROM next_mid_game_at - now()))) AS seconds_left
         FROM players WHERE account_id = $1`,
        [accountId],
      );
      return {
        problem: (row?.mid_game_problem ?? null) as MidGameProblem | null,
        secondsUntilNext: Number(row?.seconds_left ?? 0),
      };
    },
  };
}

export type MidGameStore = ReturnType<typeof createMidGameStore>;

/** Also locks the player until the transaction ends. False when a slow request lost its turn. */
async function holdsReservation(query: Query, accountId: number, reservation: Reservation) {
  const rows = await query(
    `SELECT 1 FROM players
     WHERE account_id = $1 AND next_mid_game_at = $2::timestamptz FOR UPDATE`,
    [accountId, reservation],
  );
  return rows.length > 0;
}
