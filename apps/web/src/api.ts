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

export interface WinRate {
  wins: number;
  losses: number;
  /** Matches without a recorded win or loss. */
  noResult: number;
  /** Null when there are no wins or losses. */
  winPercent: number | null;
  smallSample: boolean;
}

export interface WinRates {
  standard: WinRate;
  ranked: WinRate;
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
  winRates: WinRates;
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
        winRates {
          standard { wins losses noResult winPercent smallSample }
          ranked { wins losses noResult winPercent smallSample }
        }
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

export interface MidGameGroup {
  wins: number;
  matches: number;
  /** Null when there are no matches. */
  winPercent: number | null;
  sharePercent: number | null;
}

export interface MidGameMode {
  keptUp: MidGameGroup;
  fellBehind: MidGameGroup;
  /** About the matches where the player fell behind, compared with the others. */
  conclusion:
    | 'NO_MATCHES'
    | 'TOO_FEW'
    | 'WINS_LESS_COMMON'
    | 'NO_CLEAR_DIFFERENCE'
    | 'WINS_MORE_COMMON';
}

export interface MidGame {
  /** Up to 100. */
  matchesChecked: number;
  notLoaded: number;
  withoutData: number;
  /** Null when everything is loaded. */
  problem: Exclude<UpdateProblem, 'STALE_COPY'> | 'IN_PROGRESS' | null;
  retryAfterSeconds: number;
  /** Whether asking for more than the saved numbers may bring more matches. */
  canLoadMore: boolean;
  standard: MidGameMode;
  ranked: MidGameMode;
}

/** Quick with `savedOnly`. Without it, this can take 30 seconds when there are new matches. */
export async function getMidGame(
  accountId: string,
  savedOnly: boolean,
  signal: AbortSignal,
): Promise<MidGame> {
  const mode = `{
    keptUp { wins matches winPercent sharePercent }
    fellBehind { wins matches winPercent sharePercent }
    conclusion
  }`;
  const data = await send<{ midGame: MidGame }>(
    `query ($accountId: ID!, $savedOnly: Boolean!) {
      midGame(accountId: $accountId, savedOnly: $savedOnly) {
        matchesChecked notLoaded withoutData problem retryAfterSeconds canLoadMore
        standard ${mode}
        ranked ${mode}
      }
    }`,
    { accountId, savedOnly },
    signal,
  );
  return data.midGame;
}

export type Metric = 'SPM' | 'DEATHS_PER_10';

/** The averages and dates are null when there are too few matches. */
export interface GoalStartOption {
  /** Null means all heroes. */
  heroId: number | null;
  heroName: string | null;
  countedMatches: number;
  matchesUsed: number;
  spm: number | null;
  deathsPer10: number | null;
  firstMatchAt: string | null;
  lastMatchAt: string | null;
}

export interface GoalStart {
  matchesNeeded: number;
  suggestedHeroId: number | null;
  options: GoalStartOption[];
}

export interface Goal {
  id: string;
  metric: Metric;
  heroId: number | null;
  heroName: string | null;
  target: number;
  baseline: number;
  createdAt: string;
  status: 'ACTIVE' | 'MET';
  /** Null once the goal is met. */
  newMatches: number | null;
  matchesNeeded: number;
  matchesToMeet: number;
  /** Null until there are enough new matches. */
  current: number | null;
  progressPercent: number | null;
  comparedToStart: 'BETTER' | 'SAME' | 'WORSE' | null;
  atTarget: boolean;
  metAt: string | null;
}

const GOAL_FIELDS = `id metric heroId heroName target baseline createdAt status newMatches
  matchesNeeded matchesToMeet current progressPercent comparedToStart atTarget metAt`;

export async function getGoalStart(accountId: string, signal?: AbortSignal): Promise<GoalStart> {
  const data = await send<{ goalStart: GoalStart }>(
    `query ($accountId: ID!) {
      goalStart(accountId: $accountId) {
        matchesNeeded
        suggestedHeroId
        options {
          heroId heroName countedMatches matchesUsed spm deathsPer10 firstMatchAt lastMatchAt
        }
      }
    }`,
    { accountId },
    signal,
  );
  return data.goalStart;
}

/** This browser's goal for the player. Null when it has none, or sent no cookie. */
export async function getGoal(accountId: string, signal?: AbortSignal): Promise<Goal | null> {
  const data = await send<{ goal: Goal | null }>(
    `query ($accountId: ID!) { goal(accountId: $accountId) { ${GOAL_FIELDS} } }`,
    { accountId },
    signal,
  );
  return data.goal;
}

export interface NewGoal {
  accountId: string;
  metric: Metric;
  heroId: number | null;
  target: number;
  expectedBaseline: number;
}

/** Long enough for a slow answer. A stuck request must not hold up other tabs for longer. */
const OWNER_TIMEOUT_MS = 5_000;

/**
 * Makes sure this browser has its goal cookie. Tabs take turns: two asking together would get
 * different cookies, and the second would replace the first and lose that tab's goal. In turn,
 * the second tab already sends the first one's cookie, and the server keeps it.
 * The browser frees the lock by itself if a tab closes or crashes.
 */
async function getOwnerCookie(): Promise<void> {
  await navigator.locks.request('goal-owner', () =>
    send('mutation { startOwner }', {}, AbortSignal.timeout(OWNER_TIMEOUT_MS)),
  );
}

/**
 * Gets the cookie first, in its own request. If the browser drops it, the second request
 * arrives without it and the server saves nothing, so no goal is left that nobody can reach.
 */
export async function saveGoal(goal: NewGoal): Promise<Goal> {
  await getOwnerCookie();
  const data = await send<{ setGoal: Goal }>(
    `mutation (
      $accountId: ID!, $metric: Metric!, $heroId: Int, $target: Float!, $expectedBaseline: Float!
    ) {
      setGoal(
        accountId: $accountId, metric: $metric, heroId: $heroId
        target: $target, expectedBaseline: $expectedBaseline
      ) { ${GOAL_FIELDS} }
    }`,
    { ...goal },
  );
  return data.setGoal;
}

/** Null once ended. Gives the goal back if it turns out to be met. */
export async function endGoal(accountId: string, goalId: string): Promise<Goal | null> {
  const data = await send<{ endGoal: Goal | null }>(
    `mutation ($accountId: ID!, $goalId: ID!) {
      endGoal(accountId: $accountId, goalId: $goalId) { ${GOAL_FIELDS} }
    }`,
    { accountId, goalId },
  );
  return data.endGoal;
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
  variables: Record<string, unknown>,
  signal?: AbortSignal,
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
