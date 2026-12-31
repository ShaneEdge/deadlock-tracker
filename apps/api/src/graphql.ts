import { GraphQLError } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import { allowedHostsOnly, hasAllowedHost, readAllowedHosts } from './allowedHosts.js';
import { avatars } from './avatars.js';
import { DatabaseUnavailableError } from './db/database.js';
import type { SavedHistory, Store } from './db/store.js';
import { DeadlockApiError, fetchPlayer } from './deadlock/client.js';
import type { ClientOptions } from './deadlock/client.js';
import { MAX_ACCOUNT_ID } from './deadlock/schema.js';
import { createHeroNames } from './heroNames.js';
import { toMatchViews, toRecentAverages } from './matchHistory.js';
import type { MatchView } from './matchHistory.js';
import { findPlayers, SearchInputError, toPlayerView } from './playerSearch.js';
import type { PlayerView } from './playerSearch.js';
import { eachLookupOncePerQuery, jsonPostOnly } from './requestGuards.js';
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
  profiles: Pick<Store, 'saveProfile' | 'loadProfile'>;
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
  { getHistory, profiles }: PlayerData,
  clientOptions: ClientOptions = {},
  allowedHosts: ReadonlySet<string> = readAllowedHosts(),
) {
  const heroNames = createHeroNames(clientOptions);
  return createYoga({
    logging: 'warn', // the default logs every request
    cors: false, // stops other sites reading answers; jsonPostOnly stops them sending queries
    // Yoga serves its query page before any plugin runs, so that needs the check as well.
    graphiql: (request) => (hasAllowedHost(request, allowedHosts) ? {} : false),
    plugins: [
      allowedHostsOnly(allowedHosts), // first, so no other plugin runs for a wrong address
      avatars(clientOptions),
      jsonPostOnly,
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
              matches: matches.slice(0, limit),
            };
          },
          searchPlayers: (_parent: unknown, args: { query: string }) =>
            lookUp(() => findPlayers(args.query, clientOptions)),
          player: (_parent: unknown, args: { accountId: string }) => {
            const accountId = parseAccountId(args.accountId);
            return lookUp(() => getPlayer(accountId, profiles, clientOptions));
          },
        },
        Match: {
          heroName: async (match: MatchView) => (await heroNames()).get(match.heroId) ?? null,
        },
      },
    }),
  });
}
