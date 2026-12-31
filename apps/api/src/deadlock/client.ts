import type { z } from 'zod';
import { apiHeroSchema, apiMatchPlayersSchema, apiMatchSchema, apiPlayerSchema } from './schema.js';
import type { ApiMatch, ApiMatchPlayer, ApiPlayer } from './schema.js';

const BASE_URL = 'https://api.deadlock-api.com';
const DEFAULT_TIMEOUT_MS = 10_000;
/** The bulk answer is about 5 MB for 100 matches. Well below the 1-minute reservation. */
const BULK_TIMEOUT_MS = 30_000;
const MAX_SEARCH_RESULTS = 100;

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
  /** The IDs of dropped matches, where the ID itself was readable. */
  skippedIds: number[];
  /** True when the API was rate limited and sent its stored copy instead. */
  stale: boolean;
  /** How long the API asked us to wait, when it said so with a stored copy. */
  retryAfterSeconds: number | null;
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
  options: ClientOptions = {},
): Promise<FetchedHistory> {
  const { response, text } = await request(`/v1/players/${accountId}/match-history`, options);

  if (response.status === 429) {
    // The API documents that a 429 can still carry the stored match list.
    const stored = parseRows(text, apiMatchSchema);
    if (stored !== null && stored.rows.length > 0) {
      return {
        matches: stored.rows,
        skippedInvalid: stored.rejected.length,
        skippedIds: readableIds(stored.rejected),
        stale: true,
        retryAfterSeconds: parseRetryAfter(response.headers.get('retry-after')),
      };
    }
  }
  const { rows, rejected } = readList(response, text, apiMatchSchema, 'matches');
  return {
    matches: rows,
    skippedInvalid: rejected.length,
    skippedIds: readableIds(rejected),
    stale: false,
    retryAfterSeconds: null,
  };
}

const matchIdOnly = apiMatchSchema.pick({ match_id: true });

function readableIds(rejected: unknown[]): number[] {
  return rejected.flatMap((row) => {
    const result = matchIdOnly.safeParse(row);
    return result.success ? [result.data.match_id] : [];
  });
}

/**
 * Finds players by Steam name, best match first. The API leaves out anyone with no
 * matches in the last 30 days, even with a minimum of 0; those need fetchPlayer.
 */
export async function searchPlayersByName(
  name: string,
  options: ClientOptions = {},
): Promise<ApiPlayer[]> {
  const params = new URLSearchParams({
    search_query: name,
    min_matches_played_last_30d: '0',
    limit: String(MAX_SEARCH_RESULTS),
  });
  const { response, text } = await request(`/v1/players/steam-search?${params}`, options);
  if (response.status === 404) return []; // how the API says "nobody found"
  return readList(response, text, apiPlayerSchema, 'players').rows;
}

/** Looks up one profile by account ID, active or not. Null when the API has no profile. */
export async function fetchPlayer(
  accountId: number,
  options: ClientOptions = {},
): Promise<ApiPlayer | null> {
  const { response, text } = await request(`/v1/players/steam?account_ids=${accountId}`, options);
  if (response.status === 404) return null;
  const { rows } = readList(response, text, apiPlayerSchema, 'players');
  return rows.find((player) => player.account_id === accountId) ?? null;
}

/** Every hero, including disabled ones, because old matches can still use them. */
export async function fetchHeroNames(options: ClientOptions = {}): Promise<Map<number, string>> {
  const { response, text } = await request('/v1/assets/heroes', options);
  const { rows } = readList(response, text, apiHeroSchema, 'heroes');
  return new Map(rows.map((hero) => [hero.id, hero.name]));
}

export interface FetchedMatchPlayers {
  /** By match ID. Matches the API does not have, or sent damaged, are left out. */
  found: Map<number, ApiMatchPlayer[]>;
  damaged: number;
}

/** Everyone's souls over time in several matches, in one request. Never retries. */
export async function fetchMatchPlayers(
  matchIds: number[],
  options: ClientOptions = {},
): Promise<FetchedMatchPlayers> {
  const params = new URLSearchParams({
    match_ids: matchIds.join(','),
    include_info: 'false',
    include_player_info: 'true',
    extra_player_columns: 'stats.time_stamp_s,stats.net_worth',
  });
  const { response, text } = await request(`/v1/matches/metadata?${params}`, {
    timeoutMs: BULK_TIMEOUT_MS,
    ...options,
  });
  const { rows, rejected } = readRows(response, text, apiMatchPlayersSchema, 'matches');
  return {
    found: new Map(rows.map((match) => [match.match_id, match.players])),
    damaged: rejected.length,
  };
}

/** Sends one request. Turns timeouts and connection failures into DeadlockApiError. */
async function request(
  path: string,
  { fetch: fetchFn = fetch, timeoutMs = DEFAULT_TIMEOUT_MS }: ClientOptions,
): Promise<{ response: Response; text: string }> {
  try {
    // The signal covers reading the body too, not just waiting for the first byte.
    const response = await fetchFn(`${BASE_URL}${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { response, text: await response.text() };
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
}

/** Returns the valid rows, or throws when the answer is an error or not a list. */
function readRows<Schema extends z.ZodType>(
  response: Response,
  text: string,
  schema: Schema,
  what: string,
): ParsedRows<z.output<Schema>> {
  if (response.status === 429) {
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
      parseRetryAfter(response.headers.get('retry-after')),
    );
  }

  const parsed = parseRows(text, schema);
  if (parsed === null) {
    throw new DeadlockApiError(
      'UPSTREAM_BAD_DATA',
      `The Deadlock API sent something that is not a list of ${what}.`,
    );
  }
  return parsed;
}

/** Like readRows, but also throws when there are rows and none of them are valid. */
function readList<Schema extends z.ZodType>(
  response: Response,
  text: string,
  schema: Schema,
  what: string,
): ParsedRows<z.output<Schema>> {
  const parsed = readRows(response, text, schema, what);
  if (parsed.rows.length === 0 && parsed.rejected.length > 0) {
    throw new DeadlockApiError(
      'UPSTREAM_BAD_DATA',
      `None of the ${parsed.rejected.length} ${what} from the Deadlock API were in the expected format.`,
    );
  }
  return parsed;
}

interface ParsedRows<Row> {
  rows: Row[];
  /** The rows that failed validation, exactly as they were sent. */
  rejected: unknown[];
}

/** Keeps the rows that pass validation. Returns null when the text is not a JSON list. */
function parseRows<Schema extends z.ZodType>(
  text: string,
  schema: Schema,
): ParsedRows<z.output<Schema>> | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(body)) return null;

  const rows: Array<z.output<Schema>> = [];
  const rejected: unknown[] = [];
  for (const row of body) {
    const result = schema.safeParse(row);
    if (result.success) rows.push(result.data);
    else rejected.push(row);
  }
  return { rows, rejected };
}

/** Retry-After is either a number of seconds or a date. */
function parseRetryAfter(header: string | null): number | null {
  if (header === null) return null;
  if (/^\d+$/.test(header)) return Number(header);
  const date = Date.parse(header);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}
