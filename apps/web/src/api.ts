export interface Player {
  accountId: string;
  name: string;
  avatarUrl: string | null;
  matchesLast30Days: number | null;
}

export interface PlayerSearch {
  /** The account ID that was typed, if any, even when it has no profile. */
  accountId: string | null;
  players: Player[];
  idLookupFailed: boolean;
  nameLookupFailed: boolean;
}

export type Outcome = 'WIN' | 'LOSS' | 'PENALIZED' | 'PENALIZED_PARTY' | 'NOT_SCORED' | 'UNKNOWN';

export interface Match {
  id: string;
  heroId: number;
  heroName: string | null;
  startedAt: string;
  durationSeconds: number;
  netWorth: number;
  deaths: number;
  gameMode: number;
  mode: 'STANDARD' | 'RANKED' | 'OTHER';
  outcome: Outcome;
  spm: number | null;
  deathsPer10: number | null;
  counted: boolean;
  exclusionReasons: string[];
}

export interface RecentAverages {
  matchesUsed: number;
  spm: number | null;
  deathsPer10: number | null;
}

export type UpdateProblem =
  | 'RATE_LIMITED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_UNAVAILABLE'
  | 'UPSTREAM_BAD_DATA'
  | 'STALE_COPY'
  | 'EMPTY_ANSWER';

export interface MatchHistory {
  totalMatches: number;
  skippedInvalid: number;
  /** Saved matches that were not in the last successful update. */
  missingFromLastUpdate: number;
  /** Null if no update has ever fully worked. */
  lastUpdatedAt: string | null;
  nextUpdateAt: string | null;
  /** Null when the last update worked. */
  updateProblem: UpdateProblem | null;
  recentAverages: RecentAverages;
  matches: Match[];
}

/** `code` comes from our server, or is SERVER_OFF when it did not answer properly. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function searchPlayers(query: string, signal: AbortSignal): Promise<PlayerSearch> {
  const data = await send<{ searchPlayers: PlayerSearch }>(
    `query ($query: String!) {
      searchPlayers(query: $query) {
        accountId
        idLookupFailed
        nameLookupFailed
        players { accountId name avatarUrl matchesLast30Days }
      }
    }`,
    { query },
    signal,
  );
  return data.searchPlayers;
}

export async function getPlayer(accountId: string, signal: AbortSignal): Promise<Player | null> {
  const data = await send<{ player: Player | null }>(
    `query ($accountId: ID!) {
      player(accountId: $accountId) { accountId name avatarUrl matchesLast30Days }
    }`,
    { accountId },
    signal,
  );
  return data.player;
}

export async function getMatchHistory(
  accountId: string,
  signal: AbortSignal,
): Promise<MatchHistory> {
  // 1000 is the most our server allows.
  const data = await send<{ matchHistory: MatchHistory }>(
    `query ($accountId: ID!) {
      matchHistory(accountId: $accountId, limit: 1000) {
        totalMatches
        skippedInvalid
        missingFromLastUpdate
        lastUpdatedAt
        nextUpdateAt
        updateProblem
        recentAverages { matchesUsed spm deathsPer10 }
        matches {
          id heroId heroName startedAt durationSeconds netWorth deaths gameMode mode outcome
          spm deathsPer10 counted exclusionReasons
        }
      }
    }`,
    { accountId },
    signal,
  );
  return data.matchHistory;
}

interface GraphqlAnswer<T> {
  data?: T | null;
  errors?: Array<{
    message: string;
    extensions?: { code?: string; retryAfterSeconds?: number };
  }>;
}

async function send<T>(
  query: string,
  variables: Record<string, string>,
  signal: AbortSignal,
): Promise<T> {
  let answer: GraphqlAnswer<T>;
  try {
    const response = await fetch('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal,
    });
    // When our server is off, Vite answers with something that is not JSON.
    answer = (await response.json()) as GraphqlAnswer<T>;
  } catch {
    throw new ApiError('SERVER_OFF', 'No answer from the server.');
  }
  const error = answer.errors?.[0];
  if (error) {
    throw new ApiError(
      error.extensions?.code ?? 'UNKNOWN',
      error.message,
      error.extensions?.retryAfterSeconds ?? null,
    );
  }
  if (!answer.data) throw new ApiError('UNKNOWN', 'The server sent an empty answer.');
  return answer.data;
}
