import { computeWinRates } from '@deadlock-tracker/metrics';
import { GraphQLError } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import type { Plugin, YogaInitialContext } from 'graphql-yoga';
import { allowedHostsOnly, hasAllowedHost, readAllowedHosts } from './allowedHosts.js';
import { avatars } from './avatars.js';
import { DatabaseUnavailableError } from './db/database.js';
import type { SavedHistory, Store } from './db/store.js';
import { DeadlockApiError, fetchPlayer } from './deadlock/client.js';
import type { ClientOptions } from './deadlock/client.js';
import { MAX_ACCOUNT_ID } from './deadlock/schema.js';
import { GoalError } from './goals.js';
import type { GoalInput, GoalRequest, Goals, GoalStartOption, GoalView } from './goals.js';
import { createHeroNames } from './heroNames.js';
import type { GetMidGame } from './midGame.js';
import { toMatchViews, toRecentAverages } from './matchHistory.js';
import type { MatchView } from './matchHistory.js';
import { cookieForOwner, newOwnerSecret, ownerIdOf, readOwnerSecret } from './ownerCookie.js';
import { findPlayers, SearchInputError, toPlayerView } from './playerSearch.js';
import type { PlayerView } from './playerSearch.js';
import { eachLookupOncePerQuery, jsonPostOnly, ownPagesOnly } from './requestGuards.js';
import { SyncInProgressError } from './syncMatches.js';

const DEFAULT_LIMIT = 20;
const MIN_LIMIT = 1;
const MAX_LIMIT = 1000;

const typeDefs = /* GraphQL */ `
  type Query {
    """
    A player's saved matches, newest first. Updates them from the Deadlock API first if enough
    time has passed. Can be asked for only once per query.
    """
    matchHistory(
      "The short SteamID3 number, not the 17-digit SteamID64."
      accountId: ID!
      "How many matches to return, from ${MIN_LIMIT} to ${MAX_LIMIT}."
      limit: Int = ${DEFAULT_LIMIT}
    ): MatchHistory!
    """
    Players matching a Steam name, account ID, SteamID64 or steamcommunity.com/profiles link.
    Names only find players with a match in the last 30 days; the others find anyone.
    """
    searchPlayers(query: String!): PlayerSearch!
    """
    One player's profile. Null when the Deadlock API has no profile for them. If that API
    fails, this is the profile we saved last time.
    """
    player(accountId: ID!): Player
    """
    How a player's souls from 20:00 to 30:00 went together with winning. Can take up to 30
    seconds on a first visit. Can be asked for only once per query.
    """
    midGame(
      accountId: ID!
      "Answer straight away from saved numbers, without asking the Deadlock API about matches."
      savedOnly: Boolean = false
    ): MidGame!
    "The starting averages a goal set now would get."
    goalStart(accountId: ID!): GoalStart!
    "This browser's goal for this player, if it has one. Other browsers' goals are never shown."
    goal(accountId: ID!): Goal
  }

  type Mutation {
    """
    Gives this browser the cookie its goals will belong to, unless it has one. Ask for this
    before setGoal, which refuses when the cookie did not come back.
    """
    startOwner: Boolean!
    setGoal(
      accountId: ID!
      metric: Metric!
      "Leave out for all heroes."
      heroId: Int
      "Souls per minute: a whole number. Deaths per 10 minutes: up to 2 decimals."
      target: Float!
      "The starting average the player was shown. Nothing is saved if it has changed."
      expectedBaseline: Float!
    ): Goal!
    "Null once ended. Gives the goal back if it turns out to be met, because met goals stay met."
    endGoal(accountId: ID!, goalId: ID!): Goal
  }

  enum Metric {
    SPM
    DEATHS_PER_10
  }

  type GoalStart {
    "Counted matches needed for a starting average."
    matchesNeeded: Int!
    "The hero played most in the latest 20 counted matches, if it has enough matches."
    suggestedHeroId: Int
    "All heroes first, then each hero played, most matches first."
    options: [GoalStartOption!]!
  }

  "The averages and dates are null when there are too few matches."
  type GoalStartOption {
    "Null means all heroes."
    heroId: Int
    heroName: String
    countedMatches: Int!
    "How many of them the averages use, up to 20."
    matchesUsed: Int!
    spm: Float
    deathsPer10: Float
    firstMatchAt: String
    lastMatchAt: String
  }

  type Goal {
    id: ID!
    metric: Metric!
    "Null means all heroes."
    heroId: Int
    heroName: String
    target: Float!
    "Saved once when the goal was set. Not rounded."
    baseline: Float!
    createdAt: String!
    status: GoalStatus!
    "Counted matches started after the goal was set. Null once the goal is met."
    newMatches: Int
    "New matches needed before there is a current average."
    matchesNeeded: Int!
    "New matches needed before the goal can be met."
    matchesToMeet: Int!
    "Average of the latest 10 new matches, or the average that met the goal. Not rounded."
    current: Float
    "From 0 to 100, not rounded. Null when there are too few new matches."
    progressPercent: Float
    comparedToStart: Comparison
    "Whether the current average reaches the target. The goal is only met after 10 matches."
    atTarget: Boolean!
    "When the match that met the goal started."
    metAt: String
  }

  enum GoalStatus {
    ACTIVE
    MET
  }

  enum Comparison {
    BETTER
    SAME
    WORSE
  }

  "A short number is looked up as both an ID and a name, so one lookup can fail alone."
  type PlayerSearch {
    "The account ID that was typed, if any, even when it has no profile."
    accountId: ID
    players: [Player!]!
    idLookupFailed: Boolean!
    nameLookupFailed: Boolean!
  }

  type Player {
    accountId: ID!
    name: String!
    "A path on this server. Null when the player has no usable avatar."
    avatarUrl: String
    "Null when the Deadlock API did not say."
    matchesLast30Days: Int
  }

  type MatchHistory {
    accountId: ID!
    "All saved matches, before the limit is applied."
    totalMatches: Int!
    "Matches in the last answer that were ignored because their format was unexpected."
    skippedInvalid: Int!
    """
    Saved matches that were certainly not in the last successful update. They are still included
    here. Damaged matches are not counted, and one with an unreadable ID lowers this by one,
    because it could have been any of them.
    """
    missingFromLastUpdate: Int!
    "UTC date and time of the last successful update. Null if there has never been one."
    lastUpdatedAt: String
    "UTC date and time from which the Deadlock API may be asked again."
    nextUpdateAt: String
    "Why the last update failed. Null when it worked."
    updateProblem: UpdateProblem
    "Uses the full history, whatever the limit."
    recentAverages: RecentAverages!
    "Uses the full history, whatever the limit."
    winRates: WinRates!
    matches: [Match!]!
  }

  "Pooled over the newest 10 counted matches: total souls or deaths divided by total time."
  type RecentAverages {
    "Below 10 when the player has fewer counted matches."
    matchesUsed: Int!
    "Not rounded. Null when no matches count."
    spm: Float
    "Not rounded. Null when no matches count."
    deathsPer10: Float
  }

  type WinRates {
    standard: WinRate!
    ranked: WinRate!
  }

  "Uses every saved match in the mode with a win or loss, including short and abandoned ones."
  type WinRate {
    wins: Int!
    losses: Int!
    "Matches in this mode without a recorded win or loss."
    noResult: Int!
    "From 0 to 100, not rounded. Null when there are no wins or losses."
    winPercent: Float
    "Whether there are fewer than 20 wins and losses, but at least one."
    smallSample: Boolean!
  }

  "Uses the newest 100 counted matches that reached 30 minutes, standard and ranked together."
  type MidGame {
    matchesChecked: Int!
    "How many of them the Deadlock API has not answered about yet."
    notLoaded: Int!
    "How many of them have no usable data. They are left out."
    withoutData: Int!
    "Why some are not loaded. Null when all are."
    problem: MidGameProblem
    "How long until the Deadlock API may be asked again. 0 when it may be asked now."
    retryAfterSeconds: Int!
    "Whether asking again, without savedOnly, may bring more matches."
    canLoadMore: Boolean!
    standard: MidGameMode!
    ranked: MidGameMode!
  }

  type MidGameMode {
    keptUp: MidGameGroup!
    "Earned over 10% fewer souls than the average enemy."
    fellBehind: MidGameGroup!
    conclusion: MidGameConclusion!
  }

  type MidGameGroup {
    wins: Int!
    matches: Int!
    "From 0 to 100, not rounded. Null when there are no matches."
    winPercent: Float
    "This group's share of the mode's matches, from 0 to 100, not rounded."
    sharePercent: Float
  }

  "Describes matches where the player fell behind, compared with the others. Never a cause."
  enum MidGameConclusion {
    NO_MATCHES
    "Fewer than 20 matches in at least one group."
    TOO_FEW
    WINS_LESS_COMMON
    NO_CLEAR_DIFFERENCE
    WINS_MORE_COMMON
  }

  enum MidGameProblem {
    RATE_LIMITED
    UPSTREAM_TIMEOUT
    UPSTREAM_UNAVAILABLE
    UPSTREAM_BAD_DATA
    "The Deadlock API sent none of the matches we asked for."
    EMPTY_ANSWER
    "Another request is loading them, or nobody has asked yet."
    IN_PROGRESS
  }

  type Match {
    id: ID!
    heroId: Int!
    "Null when the hero list is unavailable or does not include this hero."
    heroName: String
    "UTC date and time."
    startedAt: String!
    durationSeconds: Int!
    netWorth: Int!
    deaths: Int!
    gameMode: Int!
    matchMode: Int!
    mode: Mode!
    outcome: Outcome!
    "Souls per minute, based on final net worth. Not rounded. Null if the duration is 0."
    spm: Float
    "Not rounded. Null if the duration is 0."
    deathsPer10: Float
    "Whether the match counts toward averages and goals."
    counted: Boolean!
    "Why the match does not count. Can hold several reasons; empty when it counts."
    exclusionReasons: [String!]!
  }

  enum UpdateProblem {
    RATE_LIMITED
    UPSTREAM_TIMEOUT
    UPSTREAM_UNAVAILABLE
    UPSTREAM_BAD_DATA
    "The Deadlock API was busy and sent an older list of matches."
    STALE_COPY
    "The Deadlock API sent no matches, although we have some saved."
    EMPTY_ANSWER
  }

  enum Mode {
    STANDARD
    RANKED
    "Anything else, such as Street Brawl or a private lobby."
    OTHER
  }

  enum Outcome {
    WIN
    LOSS
    "This player was penalized, for example for abandoning."
    PENALIZED
    PENALIZED_PARTY
    NOT_SCORED
    "No result recorded, or a value we do not recognise."
    UNKNOWN
  }
`;

function badInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
}

function parseAccountId(value: string): number {
  const id = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(id >= 1 && id <= MAX_ACCOUNT_ID)) {
    throw badInput(
      `accountId must be a SteamID3 number between 1 and ${MAX_ACCOUNT_ID} (not the 17-digit SteamID64), got "${value}"`,
    );
  }
  return id;
}

function parseLimit(value: number | null | undefined): number {
  const limit = value ?? DEFAULT_LIMIT;
  if (limit < MIN_LIMIT || limit > MAX_LIMIT) {
    throw badInput(`limit must be between ${MIN_LIMIT} and ${MAX_LIMIT}, got ${limit}`);
  }
  return limit;
}

/** Runs a lookup and turns the failures we expect into errors the browser can act on. */
async function lookUp<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof SearchInputError) throw badInput(error.message);
    if (error instanceof DatabaseUnavailableError) {
      throw new GraphQLError(error.message, { extensions: { code: error.code } });
    }
    if (error instanceof GoalError) {
      throw new GraphQLError(error.message, { extensions: { code: error.code, ...error.details } });
    }
    if (error instanceof SyncInProgressError) {
      const { message, retryAfterSeconds } = error;
      throw new GraphQLError(message, { extensions: { code: 'SYNC_IN_PROGRESS', retryAfterSeconds } });
    }
    if (!(error instanceof DeadlockApiError)) throw error; // Yoga hides unexpected errors
    throw new GraphQLError(error.message, {
      extensions: {
        code: error.code,
        ...(error.retryAfterSeconds !== null && { retryAfterSeconds: error.retryAfterSeconds }),
      },
    });
  }
}

/** What the resolvers need from the database. */
export interface PlayerData {
  getHistory: (accountId: number) => Promise<SavedHistory>;
  getMidGame: GetMidGame;
  profiles: Pick<Store, 'saveProfile' | 'loadProfile'>;
  goals: Goals;
}

/** Looks up a profile and remembers it. Falls back to the saved one if the API fails. */
async function getPlayer(
  accountId: number,
  profiles: PlayerData['profiles'],
  clientOptions: ClientOptions,
): Promise<PlayerView | null> {
  try {
    const player = await fetchPlayer(accountId, clientOptions);
    if (player === null) return null;
    await profiles
      .saveProfile(accountId, { name: player.personaname, avatarUrl: player.avatarmedium })
      .catch(logProfileProblem); // still worth showing when it cannot be saved
    return toPlayerView(player);
  } catch (error) {
    if (!(error instanceof DeadlockApiError)) throw error;
    const saved = await profiles.loadProfile(accountId).catch(logProfileProblem);
    if (!saved) throw error;
    return toPlayerView({
      account_id: accountId,
      personaname: saved.name,
      avatarmedium: saved.avatarUrl,
      matches_played_last_30d: null,
    });
  }
}

function logProfileProblem(error: unknown): null {
  // The database logs its own outages.
  if (!(error instanceof DatabaseUnavailableError)) console.warn('Profile storage failed:', error);
  return null;
}

export function createGraphqlApp(
  { getHistory, getMidGame, profiles, goals }: PlayerData,
  clientOptions: ClientOptions = {},
  allowedHosts: ReadonlySet<string> = readAllowedHosts(),
) {
  const heroNames = createHeroNames(clientOptions);
  const heroName = async ({ heroId }: { heroId: number | null }) =>
    heroId === null ? null : ((await heroNames()).get(heroId) ?? null);

  const cookies = new WeakMap<Request, string>();
  const sendOwnerCookie: Plugin = {
    onResponse({ request, response }) {
      const cookie = cookies.get(request);
      if (cookie) response.headers.append('set-cookie', cookie);
    },
  };
  /** The database only ever sees this scrambled form of the cookie. */
  const ownerOf = ({ request }: YogaInitialContext) => {
    const secret = readOwnerSecret(request);
    return secret === null ? null : ownerIdOf(secret);
  };

  return createYoga({
    logging: 'warn', // the default logs every request
    cors: false, // stops other sites reading answers; jsonPostOnly stops them sending queries
    // Yoga serves its query page before any plugin runs, so that needs the check as well.
    graphiql: (request) => (hasAllowedHost(request, allowedHosts) ? {} : false),
    plugins: [
      allowedHostsOnly(allowedHosts), // first, so no other plugin runs for a wrong address
      avatars(clientOptions),
      jsonPostOnly,
      ownPagesOnly,
      sendOwnerCookie,
      eachLookupOncePerQuery,
    ],
    schema: createSchema({
      typeDefs,
      resolvers: {
        Query: {
          matchHistory: async (
            _parent: unknown,
            args: { accountId: string; limit?: number | null },
          ) => {
            // Check both inputs before spending a request on the Deadlock API.
            const accountId = parseAccountId(args.accountId);
            const limit = parseLimit(args.limit);

            const history = await lookUp(() => getHistory(accountId));
            const matches = toMatchViews(history.matches);
            return {
              accountId: String(accountId),
              totalMatches: matches.length,
              skippedInvalid: history.skippedInvalid,
              missingFromLastUpdate: history.missing,
              lastUpdatedAt: history.lastUpdatedAt?.toISOString() ?? null,
              nextUpdateAt: history.nextUpdateAt?.toISOString() ?? null,
              updateProblem: history.problem,
              recentAverages: toRecentAverages(matches),
              winRates: computeWinRates(history.matches),
              matches: matches.slice(0, limit),
            };
          },
          searchPlayers: (_parent: unknown, args: { query: string }) =>
            lookUp(() => findPlayers(args.query, clientOptions)),
          player: (_parent: unknown, args: { accountId: string }) => {
            const accountId = parseAccountId(args.accountId);
            return lookUp(() => getPlayer(accountId, profiles, clientOptions));
          },
          midGame: (
            _parent: unknown,
            args: { accountId: string; savedOnly?: boolean | null },
          ) => {
            const accountId = parseAccountId(args.accountId);
            return lookUp(() => getMidGame(accountId, { savedOnly: args.savedOnly ?? false }));
          },
          goalStart: (_parent: unknown, args: { accountId: string }) => {
            const accountId = parseAccountId(args.accountId);
            return lookUp(() => goals.getStart(accountId));
          },
          goal: async (
            _parent: unknown,
            args: { accountId: string },
            context: YogaInitialContext,
          ) => {
            const accountId = parseAccountId(args.accountId);
            const goal = await lookUp(() => goals.get(ownerOf(context), accountId));
            const secret = readOwnerSecret(context.request);
            // Browsers drop cookies after 400 days at most, so start the count again.
            if (goal && secret) cookies.set(context.request, cookieForOwner(secret));
            return goal;
          },
        },
        Mutation: {
          startOwner: (_parent: unknown, _args: unknown, { request }: YogaInitialContext) => {
            const secret = readOwnerSecret(request) ?? newOwnerSecret();
            cookies.set(request, cookieForOwner(secret));
            return true;
          },
          setGoal: (
            _parent: unknown,
            args: GoalInput & { accountId: string },
            context: YogaInitialContext,
          ) => {
            const accountId = parseAccountId(args.accountId);
            const request: GoalRequest = { ...args, accountId, heroId: args.heroId ?? null };
            return lookUp(() => goals.set(ownerOf(context), request));
          },
          endGoal: (
            _parent: unknown,
            args: { accountId: string; goalId: string },
            context: YogaInitialContext,
          ) => {
            const accountId = parseAccountId(args.accountId);
            return lookUp(() => goals.end(ownerOf(context), accountId, args.goalId));
          },
        },
        // The names on the left are what GraphQL shows; the values are what our code uses.
        Metric: { SPM: 'spm', DEATHS_PER_10: 'deaths_per_10' },
        GoalStatus: { ACTIVE: 'active', MET: 'met' },
        Comparison: { BETTER: 'better', SAME: 'same', WORSE: 'worse' },
        Match: { heroName: (match: MatchView) => heroName(match) },
        Goal: { heroName: (goal: GoalView) => heroName(goal) },
        GoalStartOption: { heroName: (option: GoalStartOption) => heroName(option) },
      },
    }),
  });
}
