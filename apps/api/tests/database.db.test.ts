import { connect, createServer } from 'node:net';
import type { AddressInfo, Server } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../src/db/database.js';
import type { Database } from '../src/db/database.js';
import { createGoalStore } from '../src/db/goalStore.js';
import { createMidGameStore } from '../src/db/midGameStore.js';
import { createStore } from '../src/db/store.js';
import { createGoals } from '../src/goals.js';
import { createGraphqlApp } from '../src/graphql.js';
import { createMidGame } from '../src/midGame.js';
import { createMatchSync } from '../src/syncMatches.js';
import { calledPaths, json, routedFetch, sample, samplePlayers } from './helpers.js';
import { createTestDatabase, TEST_SERVER } from './testDatabase.js';

let test: Awaited<ReturnType<typeof createTestDatabase>>;
const opened: Database[] = [];
function open(settings: Parameters<typeof createDatabase>[0]) {
  const db = createDatabase(settings);
  opened.push(db);
  return db;
}
beforeAll(async () => void (test = await createTestDatabase()));
afterAll(() => test.drop());
beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(opened.splice(0).map((db) => db.close()));
});

/** The whole app, as server.ts builds it. */
function createApp(db: Database, fetch: typeof globalThis.fetch) {
  const store = createStore(db);
  const getHistory = createMatchSync(store, { fetch });
  const goals = createGoals(createGoalStore(db), getHistory);
  const getMidGame = createMidGame(createMidGameStore(db), getHistory, { fetch });
  const app = createGraphqlApp({ getHistory, getMidGame, profiles: store, goals }, { fetch });
  return async (query: string) => {
    const response = await app.fetch('http://localhost/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    return (await response.json()) as {
      data?: Record<string, Record<string, unknown> | null> | null;
      errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
    };
  };
}

async function unusedPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const HISTORY = `{ matchHistory(accountId: "1001") {
  totalMatches missingFromLastUpdate lastUpdatedAt nextUpdateAt updateProblem
} }`;

describe('when the database is off', () => {
  it('says so without details, leaves the match API alone, and search still works', async () => {
    const port = await unusedPort();
    const db = open({ ...TEST_SERVER, port, password: 'secret-password' });
    const fetch = routedFetch({
      history: json(sample),
      search: json(samplePlayers),
      profile: json(samplePlayers),
    });
    const ask = createApp(db, fetch);

    const { errors } = await ask(HISTORY);
    expect(errors?.[0]?.extensions?.code).toBe('DATABASE_UNAVAILABLE');
    expect(JSON.stringify(errors)).not.toMatch(new RegExp(`secret|127\\.0|${port}|ECONN`));
    expect(calledPaths(fetch)).toEqual([]);

    const id = samplePlayers[0]?.account_id;
    const search = await ask('{ searchPlayers(query: "owl") { players { name } } }');
    expect(search.errors).toBeUndefined();
    const profile = await ask(`{ player(accountId: "${id}") { name } }`);
    expect(profile.data?.player?.name).toBe(samplePlayers[0]?.personaname);
  });

  it('works once the database comes on, without a restart', async () => {
    const port = await unusedPort();
    const db = open({ ...test.settings, port });
    const ask = createApp(db, routedFetch({ history: json(sample) }));
    expect((await ask(HISTORY)).errors?.[0]?.extensions?.code).toBe('DATABASE_UNAVAILABLE');

    // "Turns on" the database: passes everything sent to that port on to the test server.
    const relay: Server = createServer((from) => {
      const to = connect(TEST_SERVER.port, TEST_SERVER.host);
      from.pipe(to).pipe(from);
      from.on('error', () => to.destroy());
      to.on('error', () => from.destroy());
    });
    relay.listen(port, '127.0.0.1');
    try {
      expect(await ask(HISTORY)).toMatchObject({
        data: {
          matchHistory: {
            totalMatches: sample.length,
            missingFromLastUpdate: 0,
            lastUpdatedAt: expect.stringMatching(/^\d{4}-.*Z$/),
            nextUpdateAt: expect.stringMatching(/^\d{4}-.*Z$/),
            updateProblem: null,
          },
        },
      });
    } finally {
      relay.close();
    }
  });
});

describe('when the password is wrong', () => {
  const user = 'needs_password';
  const password = 'correct-password';
  beforeAll(async () => {
    await test.db.query(`DROP ROLE IF EXISTS ${user}`);
    await test.db.query(`CREATE ROLE ${user} SUPERUSER LOGIN PASSWORD '${password}'`);
  });
  afterAll(() => test.db.query(`DROP ROLE IF EXISTS ${user}`));

  it.each([
    ['wrong', { user, password: 'wrong-password' }],
    ['empty', { user, password: '' }],
  ])('says to check it, without details (%s)', async (_name, login) => {
    const fetch = routedFetch({ history: json(sample) });
    const { errors } = await createApp(open({ ...test.settings, ...login }), fetch)(HISTORY);
    expect(errors?.[0]?.extensions?.code).toBe('DATABASE_LOGIN_FAILED');
    expect(JSON.stringify(errors)).not.toMatch(/needs_password|correct|wrong|127\.0|5433|SASL/);
    expect(calledPaths(fetch)).toEqual([]);
  });

  it('leaves no connections open when it is empty', async () => {
    const db = open({ ...test.settings, user, password: '' });
    for (let i = 0; i < 3; i += 1) await db.query('SELECT 1').catch(() => {});
    await vi.waitFor(async () => {
      const rows = await test.db.query(
        "SELECT pid FROM pg_stat_activity WHERE state = 'starting'",
      );
      expect(rows).toEqual([]);
    });
  });

  it('works with the right one', async () => {
    const db = open({ ...test.settings, user, password });
    expect(await db.query('SELECT current_user::text AS name')).toEqual([{ name: user }]);
  });
});

describe('when connections are cut', () => {
  const cutAll = (name: string) =>
    test.db.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1',
      [name],
    );

  it('survives losing an unused connection', async () => {
    const db = open({ ...test.settings, application_name: 'unused' });
    await db.query('SELECT 1');
    await cutAll('unused');
    await vi.waitFor(() =>
      expect(console.warn).toHaveBeenCalledWith('Lost a database connection:', expect.anything()),
    );
    expect(await db.query('SELECT 1 AS one')).toEqual([{ one: 1 }]);
  });

  it.each([
    ['during a statement', 'SELECT pg_sleep(5)'],
    ['between two statements', null],
  ])('reports an outage %s, then recovers', async (when, sql) => {
    const db = open({ ...test.settings, application_name: when });
    const work = db.transaction(async (query) => {
      await query('SELECT 1');
      await Promise.all([sql && query(sql), cutAll(when)]);
      await vi.waitFor(() =>
        expect(console.warn).toHaveBeenCalledWith('Lost a database connection:', expect.anything()),
      );
      await query('SELECT 1');
    });
    await expect(work).rejects.toMatchObject({ name: 'DatabaseUnavailableError' });
    expect(await db.query('SELECT 1 AS one')).toEqual([{ one: 1 }]);
  });

  it('does not call a mistake in our own SQL an outage', async () => {
    await expect(test.db.query('SELECT nonsense')).rejects.toMatchObject({ code: '42703' });
  });
});

describe('setting up the tables', () => {
  it('is safe from several servers at once, and again later', async () => {
    const fresh = await createTestDatabase();
    try {
      const servers = Array.from({ length: 5 }, () => open(fresh.settings));
      await Promise.all(servers.map((db) => db.query('SELECT 1')));
      await createStore(fresh.db).saveProfile(1, { name: 'Kept', avatarUrl: null });
      const later = open(fresh.settings);
      expect(await later.query('SELECT version FROM schema_migrations')).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }]);
      expect(await createStore(later).loadProfile(1)).toEqual({ name: 'Kept', avatarUrl: null });
    } finally {
      await Promise.all(opened.splice(0).map((db) => db.close()));
      await fresh.drop();
    }
  });
});

describe('saved profiles', () => {
  const player = samplePlayers[0]!;
  const query = `{ player(accountId: "${player.account_id}") { name avatarUrl matchesLast30Days } }`;
  beforeEach(() => test.db.query('TRUNCATE players, matches, goals, mid_game'));

  it('are used when the profile lookup fails', async () => {
    const live = await createApp(test.db, routedFetch({ profile: json([player]) }))(query);
    const down = routedFetch({ profile: json('', { status: 500 }) });
    const saved = await createApp(test.db, down)(query);
    expect(saved.errors).toBeUndefined();
    expect(saved.data?.player).toEqual({ ...live.data?.player, matchesLast30Days: null });
  });

  it('give the original error when there is none', async () => {
    const down = routedFetch({ profile: json('', { status: 500 }) });
    const { errors } = await createApp(test.db, down)(query);
    expect(errors?.[0]?.extensions?.code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('do not delay the first match sync', async () => {
    const ask = createApp(
      test.db,
      routedFetch({ profile: json([{ ...player, account_id: 1001 }]), history: json(sample) }),
    );
    await ask('{ player(accountId: "1001") { name } }');
    expect((await ask(HISTORY)).data?.matchHistory?.totalMatches).toBe(sample.length);
  });

  it('are not made for search results', async () => {
    await createApp(test.db, routedFetch({ search: json(samplePlayers) }))(
      '{ searchPlayers(query: "owl") { players { name } } }',
    );
    expect(await test.db.query('SELECT * FROM players')).toEqual([]);
  });
});
