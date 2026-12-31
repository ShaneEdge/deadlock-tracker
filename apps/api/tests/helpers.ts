import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { fetchMatchHistory } from '../src/deadlock/client.js';
import type { ClientOptions } from '../src/deadlock/client.js';
import type { GoalStore } from '../src/db/goalStore.js';
import { createGoals } from '../src/goals.js';
import { createGraphqlApp } from '../src/graphql.js';
import type { GetMidGame } from '../src/midGame.js';

const noGoals: GoalStore = {
  now: async () => new Date(),
  load: async () => null,
  create: async () => null,
  markMet: async () => {},
  end: async () => {},
};

/**
 * The app without a database: every request goes to the (fake) Deadlock API and nothing is
 * saved. For tests about everything except saving; those are in the *.db.test.ts files.
 */
export function createTestApp(
  clientOptions: ClientOptions,
  allowedHosts?: ReadonlySet<string>,
  getMidGame: GetMidGame = async () => {
    throw new Error('This test does not expect a mid game');
  },
) {
  return createGraphqlApp(
    {
      getHistory: async (accountId) => {
        const { matches, skippedInvalid, stale } = await fetchMatchHistory(accountId, clientOptions);
        return {
          matches,
          skippedInvalid,
          missing: 0,
          lastUpdatedAt: null,
          nextUpdateAt: null,
          secondsUntilNextUpdate: 0,
          problem: stale ? 'STALE_COPY' : null,
        };
      },
      getMidGame,
      profiles: { saveProfile: async () => {}, loadProfile: async () => null },
      goals: createGoals(noGoals, (accountId) => fetchMatchHistory(accountId, clientOptions)),
    },
    clientOptions,
    allowedHosts,
  );
}

/**
 * Real rows from the Deadlock API with the account ID, match IDs and dates replaced.
 * Kept in the API's own order (newest first).
 */
export const sample = JSON.parse(
  readFileSync(new URL('./fixtures/match-history.sample.json', import.meta.url), 'utf8'),
) as Array<Record<string, unknown>>;

/** A stand-in for fetch that always gives the same answer. */
export function fakeFetch(body: unknown, init: ResponseInit = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return vi.fn<typeof fetch>(async () => new Response(text, init));
}

function readFixture(name: string) {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as Array<
    Record<string, unknown>
  >;
}

/** The shape of real answers, with every name, ID, avatar, date and friend made up. */
export const samplePlayers = readFixture('players.sample.json');
export const sampleHeroes = readFixture('heroes.sample.json');

type Answer = () => Response | Promise<Response>;

export function json(body: unknown, init: ResponseInit = {}): Answer {
  return () => new Response(typeof body === 'string' ? body : JSON.stringify(body), init);
}

/** A stand-in for fetch that answers by address. An address not listed is an error. */
export function routedFetch(routes: {
  search?: Answer;
  profile?: Answer;
  heroes?: Answer;
  history?: Answer;
  midGame?: Answer;
}) {
  return vi.fn<typeof fetch>(async (input) => {
    const { pathname } = new URL(String(input));
    const answer = pathname.endsWith('/steam-search')
      ? routes.search
      : pathname.endsWith('/players/steam')
        ? routes.profile
        : pathname.endsWith('/heroes')
          ? routes.heroes
          : pathname.endsWith('/match-history')
            ? routes.history
            : pathname.endsWith('/matches/metadata')
              ? routes.midGame
              : undefined;
    if (!answer) throw new Error(`Unexpected request to ${pathname}`);
    return answer();
  });
}

export function calledPaths(fetch: ReturnType<typeof routedFetch>): string[] {
  return fetch.mock.calls.map(([input]) => String(input).replace('https://api.deadlock-api.com', ''));
}
