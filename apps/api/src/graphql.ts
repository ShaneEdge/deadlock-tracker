import { GraphQLError } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import { allowedHostsOnly, hasAllowedHost, readAllowedHosts } from './allowedHosts.js';
import { avatars } from './avatars.js';
import { DeadlockApiError, fetchMatchHistory, fetchPlayer } from './deadlock/client.js';
import type { ClientOptions } from './deadlock/client.js';
import { MAX_ACCOUNT_ID } from './deadlock/schema.js';
import { createHeroNames } from './heroNames.js';
import { toMatchViews, toRecentAverages } from './matchHistory.js';
import type { MatchView } from './matchHistory.js';
import { findPlayers, SearchInputError, toPlayerView } from './playerSearch.js';
import { eachLookupOncePerQuery, jsonPostOnly } from './requestGuards.js';

const DEFAULT_LIMIT = 20;
const MIN_LIMIT = 1;
const MAX_LIMIT = 1000;

const typeDefs = /* GraphQL */ `
  type Query {
    "A player's matches, newest first. Can be asked for only once per query."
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
    "One player's profile. Null when the Deadlock API has no profile for them."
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
    "All valid matches found, before the limit is applied."
    totalMatches: Int!
    "Matches left out because the Deadlock API sent them in an unexpected format."
    skippedInvalid: Int!
    "True when the Deadlock API was rate limited and sent an older stored copy."
    stale: Boolean!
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
    if (!(error instanceof DeadlockApiError)) throw error; // Yoga hides unexpected errors
    throw new GraphQLError(error.message, {
      extensions: {
        code: error.code,
        ...(error.retryAfterSeconds !== null && { retryAfterSeconds: error.retryAfterSeconds }),
      },
    });
  }
}

export function createGraphqlApp(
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

            const history = await lookUp(() => fetchMatchHistory(accountId, clientOptions));
            const matches = toMatchViews(history.matches);
            return {
              accountId: String(accountId),
              totalMatches: matches.length,
              skippedInvalid: history.skippedInvalid,
              stale: history.stale,
              recentAverages: toRecentAverages(matches),
              matches: matches.slice(0, limit),
            };
          },
          searchPlayers: (_parent: unknown, args: { query: string }) =>
            lookUp(() => findPlayers(args.query, clientOptions)),
          player: async (_parent: unknown, args: { accountId: string }) => {
            const accountId = parseAccountId(args.accountId);
            const player = await lookUp(() => fetchPlayer(accountId, clientOptions));
            return player && toPlayerView(player);
          },
        },
        Match: {
          heroName: async (match: MatchView) => (await heroNames()).get(match.heroId) ?? null,
        },
      },
    }),
  });
}
