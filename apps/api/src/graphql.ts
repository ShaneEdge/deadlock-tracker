import { GraphQLError } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import { DeadlockApiError, fetchMatchHistory } from './deadlock/client.js';
import type { ClientOptions, FetchedHistory } from './deadlock/client.js';
import { toMatchViews } from './matchHistory.js';
import { jsonPostOnly, oneMatchHistoryPerQuery } from './requestGuards.js';

const DEFAULT_LIMIT = 20;
const MIN_LIMIT = 1;
const MAX_LIMIT = 1000;
const MAX_ACCOUNT_ID = 4_294_967_295; // account IDs are unsigned 32-bit numbers

const typeDefs = /* GraphQL */ `
  type Query {
    "A player's matches, newest first. Can be asked for only once per query."
    matchHistory(
      "The short SteamID3 number, not the 17-digit SteamID64."
      accountId: ID!
      "How many matches to return, from ${MIN_LIMIT} to ${MAX_LIMIT}."
      limit: Int = ${DEFAULT_LIMIT}
    ): MatchHistory!
  }

  type MatchHistory {
    accountId: ID!
    "All valid matches found, before the limit is applied."
    totalMatches: Int!
    "Matches left out because the Deadlock API sent them in an unexpected format."
    skippedInvalid: Int!
    "True when the Deadlock API was rate limited and sent an older stored copy."
    stale: Boolean!
    matches: [Match!]!
  }

  type Match {
    id: ID!
    heroId: Int!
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

async function loadHistory(accountId: number, options: ClientOptions): Promise<FetchedHistory> {
  try {
    return await fetchMatchHistory(accountId, options);
  } catch (error) {
    if (!(error instanceof DeadlockApiError)) throw error; // Yoga hides unexpected errors
    throw new GraphQLError(error.message, {
      extensions: {
        code: error.code,
        ...(error.retryAfterSeconds !== null && { retryAfterSeconds: error.retryAfterSeconds }),
      },
    });
  }
}

export function createGraphqlApp(clientOptions: ClientOptions = {}) {
  return createYoga({
    logging: 'warn', // the default logs every request
    cors: false, // stops other sites reading answers; jsonPostOnly stops them sending queries
    plugins: [jsonPostOnly, oneMatchHistoryPerQuery],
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

            const history = await loadHistory(accountId, clientOptions);
            return {
              accountId: String(accountId),
              totalMatches: history.matches.length,
              skippedInvalid: history.skippedInvalid,
              stale: history.stale,
              matches: toMatchViews(history.matches).slice(0, limit),
            };
          },
        },
      },
    }),
  });
}
