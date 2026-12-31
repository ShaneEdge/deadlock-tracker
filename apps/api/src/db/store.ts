import type { DeadlockApiErrorCode, FetchedHistory } from '../deadlock/client.js';
import type { ApiMatch } from '../deadlock/schema.js';
import type { Database, Query, Row } from './database.js';

/**
 * Why the last sync failed. STALE_COPY: the API was busy and sent an older list.
 * EMPTY_ANSWER: the API sent no matches for a player who has saved ones.
 */
export type SyncProblem = DeadlockApiErrorCode | 'STALE_COPY' | 'EMPTY_ANSWER';

export interface SavedHistory {
  matches: ApiMatch[];
  /** Matches in the last answer that failed validation. */
  skippedInvalid: number;
  /** Saved matches that were certainly not in the last successful answer. */
  missing: number;
  /** The last successful sync. Null if there has never been one. */
  lastUpdatedAt: Date | null;
  nextUpdateAt: Date | null;
  secondsUntilNextUpdate: number;
  /** Null when the last sync worked. */
  problem: SyncProblem | null;
}

export interface SavedProfile {
  name: string;
  avatarUrl: string | null;
}

/** Proof that this sync has the player's turn. Text, because a JavaScript Date loses precision. */
export type Reservation = string;

const MIN_WAIT_AFTER_FAILURE_S = 60;
const MAX_WAIT_AFTER_FAILURE_S = 60 * 60;

/** Seconds to wait after a failure: at least 1 minute, and as long as the API asks, up to 1 hour. */
export function waitAfterFailure(retryAfterSeconds: number | null): number {
  return Math.min(
    Math.max(retryAfterSeconds ?? 0, MIN_WAIT_AFTER_FAILURE_S),
    MAX_WAIT_AFTER_FAILURE_S,
  );
}

/** All the SQL about players and matches. Times come from the database's clock. */
export function createStore(db: Database) {
  return {
    /**
     * Takes the player's turn for 1 minute. Null when the next sync is not allowed yet.
     * This is a single statement, so when two arrive together Postgres lets only one through.
     */
    async reserveSync(accountId: number): Promise<Reservation | null> {
      const [row] = await db.query(
        `INSERT INTO players (account_id, next_sync_at)
         VALUES ($1, now() + interval '1 minute')
         ON CONFLICT (account_id) DO UPDATE SET next_sync_at = EXCLUDED.next_sync_at
         WHERE players.next_sync_at IS NULL OR players.next_sync_at <= now()
         RETURNING next_sync_at::text AS reservation`,
        [accountId],
      );
      return row ? String(row.reservation) : null;
    },

    /** Saves an answer. Never deletes matches. Does nothing if another sync has taken over. */
    saveAnswer(accountId: number, reservation: Reservation, answer: FetchedHistory): Promise<void> {
      return db.transaction(async (query) => {
        if (!(await holdsReservation(query, accountId, reservation))) return;
        const matches = uniqueMatches(answer.matches);

        if (answer.stale) {
          // An older copy may fill gaps, but must not replace newer data.
          await insertMatches(query, accountId, matches, 'DO NOTHING');
          await recordFailure(query, accountId, 'STALE_COPY', answer.retryAfterSeconds);
          await query('UPDATE players SET last_skipped_invalid = $2 WHERE account_id = $1', [
            accountId,
            answer.skippedInvalid,
          ]);
          return;
        }

        const [saved] = await query(
          `SELECT count(*) AS total, count(*) FILTER (WHERE match_id <> ALL ($2::bigint[])) AS unaccounted
           FROM matches WHERE account_id = $1`,
          [accountId, [...matches.map((match) => match.match_id), ...answer.skippedIds]],
        );
        // A damaged match with an unreadable ID could be any of the unaccounted ones. Leave out
        // one for each, so we never call a match absent when the API may have sent it.
        const unreadable = answer.skippedInvalid - answer.skippedIds.length;
        const missing = Math.max(0, Number(saved?.unaccounted) - unreadable);
        if (matches.length === 0 && Number(saved?.total) > 0) {
          await recordFailure(query, accountId, 'EMPTY_ANSWER', null);
          return;
        }

        await insertMatches(query, accountId, matches, UPDATE_IF_CHANGED);
        // The reservation ends 1 minute after the start, so this is 10 minutes after the start.
        await query(
          `UPDATE players SET
             last_synced_at = now(),
             next_sync_at = next_sync_at + interval '9 minutes',
             last_problem = NULL,
             last_skipped_invalid = $2,
             last_missing = $3
           WHERE account_id = $1`,
          [accountId, answer.skippedInvalid, missing],
        );
      });
    },

    /** Records a failed sync. Saved matches and the last successful time stay as they were. */
    saveFailure(
      accountId: number,
      reservation: Reservation,
      problem: SyncProblem,
      retryAfterSeconds: number | null,
    ): Promise<void> {
      return db.transaction(async (query) => {
        if (!(await holdsReservation(query, accountId, reservation))) return;
        await recordFailure(query, accountId, problem, retryAfterSeconds);
      });
    },

    async loadHistory(accountId: number): Promise<SavedHistory> {
      const [player] = await db.query(
        `SELECT last_synced_at, next_sync_at, last_problem, last_skipped_invalid, last_missing,
           greatest(0, ceil(extract(epoch FROM next_sync_at - now()))) AS seconds_left
         FROM players WHERE account_id = $1`,
        [accountId],
      );
      const rows = await db.query('SELECT * FROM matches WHERE account_id = $1', [accountId]);
      return {
        matches: rows.map(toApiMatch),
        skippedInvalid: Number(player?.last_skipped_invalid ?? 0),
        missing: Number(player?.last_missing ?? 0),
        lastUpdatedAt: (player?.last_synced_at ?? null) as Date | null,
        nextUpdateAt: (player?.next_sync_at ?? null) as Date | null,
        secondsUntilNextUpdate: Number(player?.seconds_left ?? 0),
        problem: (player?.last_problem ?? null) as SyncProblem | null,
      };
    },

    async saveProfile(accountId: number, profile: SavedProfile): Promise<void> {
      await db.query(
        `INSERT INTO players (account_id, name, avatar_url) VALUES ($1, $2, $3)
         ON CONFLICT (account_id) DO UPDATE
         SET name = EXCLUDED.name, avatar_url = EXCLUDED.avatar_url`,
        [accountId, profile.name, profile.avatarUrl],
      );
    },

    /** Null when we have never saved a profile for this player. */
    async loadProfile(accountId: number): Promise<SavedProfile | null> {
      const [row] = await db.query(
        'SELECT name, avatar_url FROM players WHERE account_id = $1 AND name IS NOT NULL',
        [accountId],
      );
      return row ? { name: String(row.name), avatarUrl: row.avatar_url as string | null } : null;
    },
  };
}

export type Store = ReturnType<typeof createStore>;

/**
 * False when a slow sync outlived its minute and another one started. Otherwise this also
 * locks the player until the transaction ends, so nobody can start in between.
 */
async function holdsReservation(query: Query, accountId: number, reservation: Reservation) {
  const rows = await query(
    `SELECT 1 FROM players
     WHERE account_id = $1 AND next_sync_at = $2::timestamptz FOR UPDATE`,
    [accountId, reservation],
  );
  return rows.length > 0;
}

async function recordFailure(
  query: Query,
  accountId: number,
  problem: SyncProblem,
  retryAfterSeconds: number | null,
) {
  // Any damaged matches we counted came from an older answer, so forget them.
  await query(
    `UPDATE players SET last_problem = $2, last_skipped_invalid = 0,
       next_sync_at = now() + make_interval(secs => $3)
     WHERE account_id = $1`,
    [accountId, problem, waitAfterFailure(retryAfterSeconds)],
  );
}

/** Postgres refuses to update one row twice in a single statement, so repeats must go first. */
function uniqueMatches(matches: ApiMatch[]): ApiMatch[] {
  const seen = new Set<number>();
  return matches.filter(({ match_id }) => !seen.has(match_id) && seen.add(match_id));
}

const MATCH_DATA =
  'hero_id, start_time_s, duration_s, net_worth, deaths, outcome, game_mode, match_mode, abandoned_time_s';
const NEW_MATCH_DATA = MATCH_DATA.replace(/\w+/g, 'EXCLUDED.$&');
const OLD_MATCH_DATA = MATCH_DATA.replace(/\w+/g, 'matches.$&');
const UPDATE_IF_CHANGED = `DO UPDATE SET (${MATCH_DATA}) = ROW (${NEW_MATCH_DATA})
  WHERE (${OLD_MATCH_DATA}) IS DISTINCT FROM (${NEW_MATCH_DATA})`;

/** Sends every match in one statement, as a JSON list. */
async function insertMatches(
  query: Query,
  accountId: number,
  matches: ApiMatch[],
  ifAlreadySaved: 'DO NOTHING' | typeof UPDATE_IF_CHANGED,
) {
  const rows = matches.map((match) => ({
    match_id: match.match_id,
    hero_id: match.hero_id,
    start_time_s: match.start_time,
    duration_s: match.match_duration_s,
    net_worth: match.net_worth,
    deaths: match.player_deaths,
    outcome: match.player_match_outcome,
    game_mode: match.game_mode,
    match_mode: match.match_mode,
    abandoned_time_s: match.abandoned_time_s,
  }));
  await query(
    `INSERT INTO matches (account_id, match_id, ${MATCH_DATA})
     SELECT $1, match_id, ${MATCH_DATA} FROM jsonb_populate_recordset(NULL::matches, $2::jsonb)
     ON CONFLICT (account_id, match_id) ${ifAlreadySaved}`,
    [accountId, JSON.stringify(rows)],
  );
}

/** Large whole numbers arrive from Postgres as text, hence Number(). */
function toApiMatch(row: Row): ApiMatch {
  return {
    match_id: Number(row.match_id),
    hero_id: Number(row.hero_id),
    start_time: Number(row.start_time_s),
    match_duration_s: Number(row.duration_s),
    net_worth: Number(row.net_worth),
    player_deaths: Number(row.deaths),
    player_match_outcome: Number(row.outcome),
    game_mode: Number(row.game_mode),
    match_mode: Number(row.match_mode),
    abandoned_time_s: row.abandoned_time_s === null ? null : Number(row.abandoned_time_s),
  };
}
