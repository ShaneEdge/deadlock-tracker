import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../src/db/database.js';
import { createMidGameStore } from '../src/db/midGameStore.js';
import { createStore } from '../src/db/store.js';
import { createMidGame } from '../src/midGame.js';
import { createMatchSync } from '../src/syncMatches.js';
import { createTestApp, fakeFetch, sample } from './helpers.js';
import { createTestDatabase } from './testDatabase.js';

const PLAYER = 1001;
let test: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => void (test = await createTestDatabase()));
afterAll(() => test.drop());
beforeEach(() => test.db.query('TRUNCATE players, matches, goals, mid_game'));

/** Saves counted matches as an up-to-date player would have them. A higher ID is a newer match. */
async function savePlayer(ids: number[], changes: Record<string, unknown> = {}, player = PLAYER) {
  const rows = ids.map((id) => ({
    ...sample[0],
    match_id: id,
    start_time: 1_700_000_000 + id,
    match_duration_s: 2400,
    abandoned_time_s: 0,
    player_match_outcome: 1,
    game_mode: 1,
    match_mode: 1,
    ...changes,
  }));
  await test.db.query('UPDATE players SET next_sync_at = NULL WHERE account_id = $1', [player]);
  await createMatchSync(createStore(test.db), { fetch: fakeFetch(rows) })(player);
}

/** Two teams of six. The player is on Team0 and earns `own`; every enemy earns 6,000. */
function bulkMatch(id: number, own = 6000, account = PLAYER) {
  return {
    match_id: id,
    players: Array.from({ length: 12 }, (_, i) => ({
      account_id: i === 0 ? account : 5000 + i,
      team: i < 6 ? 'Team0' : 'Team1',
      kills: 3,
      stats_time_stamp_s: [900, 1200, 1500, 1800],
      stats_net_worth: [5000, 10_000, 12_000, 10_000 + (i === 0 ? own : 6000)],
    })),
  };
}

const askedIds = (url: unknown) =>
  (new URL(String(url)).searchParams.get('match_ids') ?? '').split(',').map(Number);

/** A Deadlock API that has every match, except as `change` says. */
const bulkApi = (change: (id: number) => unknown = (id) => bulkMatch(id)) =>
  vi.fn<typeof fetch>(async (url) =>
    new Response(JSON.stringify(askedIds(url).map(change).filter((match) => match !== null))),
  );

/** One copy of the server. A second one shares only the database. */
const server = (fetch: typeof globalThis.fetch, timeoutMs?: number) => {
  const getHistory = async (id: number) => createStore(test.db).loadHistory(id);
  return createMidGame(createMidGameStore(test.db), getHistory, {
    fetch,
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
};
const visit = (fetch: typeof globalThis.fetch) => server(fetch)(PLAYER);
const rows = () => test.db.query('SELECT * FROM mid_game ORDER BY match_id');
const pass = async (time: string) => {
  await test.db.query('UPDATE players SET next_mid_game_at = next_mid_game_at - $1::interval', [time]);
  await test.db.query('UPDATE mid_game SET next_try_at = next_try_at - $1::interval', [time]);
};
const upTo = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

describe('loading matches', () => {
  it('asks once for only the newest 100 that count and reached 30 minutes', async () => {
    await savePlayer(upTo(105));
    await savePlayer([201], { match_duration_s: 1799 });
    await savePlayer([202], { game_mode: 4 });
    const fetch = bulkApi();
    const view = await visit(fetch);

    expect(fetch).toHaveBeenCalledTimes(1);
    const url = String(fetch.mock.calls[0]?.[0]);
    expect(askedIds(url)).toEqual(upTo(105).slice(5).reverse());
    expect(url).toContain('/v1/matches/metadata?');
    expect(url).not.toContain('force_refetch');
    expect(view).toMatchObject({ matchesChecked: 100, notLoaded: 0, withoutData: 0, problem: null });
    expect(view.standard.keptUp).toMatchObject({ wins: 100, matches: 100 });
  });

  it('never asks for an answered match again, and only asks for new ones', async () => {
    await savePlayer([1, 2]);
    await visit(bulkApi());
    const fetch = bulkApi();
    await visit(fetch);
    expect(fetch).not.toHaveBeenCalled();

    await savePlayer([3]);
    expect((await visit(fetch)).matchesChecked).toBe(3);
    expect(fetch.mock.calls.map(([url]) => askedIds(url))).toEqual([[3]]);
  });

  it('asks for nothing when no match is long enough', async () => {
    await savePlayer([1], { match_duration_s: 1200 });
    const fetch = bulkApi();
    expect(await visit(fetch)).toMatchObject({ matchesChecked: 0, problem: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('saves only two numbers, and nothing about other players', async () => {
    await savePlayer([1]);
    await visit(bulkApi((id) => bulkMatch(id, 5000)));
    expect(await rows()).toEqual([
      {
        account_id: String(PLAYER),
        match_id: '1',
        status: 'ready',
        own_souls: 5000,
        enemy_souls_total: 36_000,
        tries: 1,
        next_try_at: null,
      },
    ]);
  });

  it('takes the result from the saved match, and keeps modes apart', async () => {
    await savePlayer([1], { player_match_outcome: 2 });
    await savePlayer([2], { match_mode: 4 });
    const view = await visit(bulkApi((id) => bulkMatch(id, 1000)));
    expect(view.standard.fellBehind).toMatchObject({ wins: 0, matches: 1 });
    expect(view.ranked.fellBehind).toMatchObject({ wins: 1, matches: 1 });
  });
});

describe('requests that arrive together', () => {
  it('makes one call for two on one server, and answers both', async () => {
    await savePlayer([1]);
    const fetch = bulkApi();
    const midGame = server(fetch);
    const [a, b] = await Promise.all([midGame(PLAYER), midGame(PLAYER)]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it('makes one call for ten servers, and the others say it is in progress', async () => {
    await savePlayer([1]);
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => (answer = resolve));
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      await waiting;
      return new Response(JSON.stringify([bulkMatch(1)]));
    });
    let finished = 0;
    const all = upTo(10).map(() => server(fetch)(PLAYER).finally(() => finished++));
    // The one that is asking can't finish until we answer, so wait for the other nine.
    await vi.waitFor(() => expect(finished).toBe(9), 5000);
    answer();
    const views = await Promise.all(all);
    expect(fetch).toHaveBeenCalledTimes(1);
    const waitingViews = views.filter((view) => view.problem === 'IN_PROGRESS');
    expect(waitingViews).toHaveLength(9);
    for (const view of waitingViews) {
      expect(view.notLoaded).toBe(1);
      expect(view.retryAfterSeconds).toBeGreaterThan(50);
    }
    expect(views.filter((view) => view.notLoaded === 0)).toHaveLength(1);
  });

  it('recovers 1 minute after a server crashes while asking', async () => {
    await savePlayer([1]);
    await createMidGameStore(test.db).reserve(PLAYER);
    const fetch = bulkApi();
    expect(await visit(fetch)).toMatchObject({ problem: 'IN_PROGRESS' });
    expect(fetch).not.toHaveBeenCalled();
    await pass('1 minute');
    expect(await visit(fetch)).toMatchObject({ notLoaded: 0, problem: null });
  });

  it('saves nothing when a slow request has lost its turn', async () => {
    await savePlayer([1]);
    const store = createMidGameStore(test.db);
    const slow = (await store.reserve(PLAYER))!;
    await pass('1 minute');
    await store.reserve(PLAYER);
    await store.saveAnswers(PLAYER, slow, new Map([[1, { status: 'unusable' }]]));
    await store.saveFailure(PLAYER, slow, 'RATE_LIMITED', null);
    expect(await rows()).toEqual([]);
    expect((await store.loadTurn(PLAYER)).problem).toBeNull();
  });
});

describe('matches without data', () => {
  it.each<[string, unknown]>([
    ['absent', null],
    ['damaged', { match_id: 2, players: 'nonsense' }],
  ])('saves the others when one is %s, and retries it after 1 hour, 1 day, then never', async (_name, bad) => {
    await savePlayer([1, 2, 3]);
    const fetch = bulkApi((id) => (id === 2 ? bad : bulkMatch(id)));
    expect(await visit(fetch)).toMatchObject({ notLoaded: 0, withoutData: 1, problem: null });
    expect((await visit(fetch)).standard.keptUp.matches).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(1);

    const absent = bulkApi(() => null);
    await pass('59 minutes');
    await visit(absent);
    expect(absent).not.toHaveBeenCalled();
    await pass('1 minute');
    await visit(absent);
    expect(absent).toHaveBeenCalledTimes(1);
    expect(askedIds(absent.mock.calls[0]?.[0])).toEqual([2]);
    await pass('23 hours');
    await visit(absent);
    expect(absent).toHaveBeenCalledTimes(1);
    await pass('1 hour');
    await visit(absent);
    expect(absent).toHaveBeenCalledTimes(2);
    await pass('1000 days');
    await visit(absent);
    expect(absent).toHaveBeenCalledTimes(2);
  });

  it('uses a match that turns up later', async () => {
    await savePlayer([1]);
    await visit(bulkApi(() => null));
    await pass('1 hour');
    expect(await visit(bulkApi())).toMatchObject({ withoutData: 0, standard: { keptUp: { matches: 1 } } });
  });

  it('never asks again about a match the player is hidden in', async () => {
    await savePlayer([1]);
    const fetch = bulkApi((id) => bulkMatch(id, 6000, 0));
    expect(await visit(fetch)).toMatchObject({ withoutData: 1, notLoaded: 0 });
    await pass('1000 days');
    await visit(fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('failures', () => {
  const slow = () =>
    vi.fn<typeof fetch>().mockRejectedValue(new DOMException('slow', 'TimeoutError'));
  it.each<[string, () => typeof fetch, number]>([
    ['RATE_LIMITED', () => fakeFetch({}, { status: 429 }), 60],
    ['RATE_LIMITED', () => fakeFetch({}, { status: 429, headers: { 'retry-after': '300' } }), 300],
    ['RATE_LIMITED', () => fakeFetch({}, { status: 429, headers: { 'retry-after': '99999' } }), 3600],
    ['UPSTREAM_UNAVAILABLE', () => fakeFetch('', { status: 503, headers: { 'retry-after': '90' } }), 90],
    ['UPSTREAM_TIMEOUT', slow, 60],
    ['UPSTREAM_BAD_DATA', () => fakeFetch('<html>'), 60],
  ])('%s: keeps saved numbers, uses no tries and waits', async (problem, failing, wait) => {
    await savePlayer([1]);
    await visit(bulkApi());
    await savePlayer([2]);
    const before = await test.db.query('SELECT next_sync_at, last_problem FROM players');

    const view = await visit(failing());
    expect(view).toMatchObject({ notLoaded: 1, problem, standard: { keptUp: { matches: 1 } } });
    expect(view.retryAfterSeconds).toBeGreaterThan(wait - 5);
    expect(view.retryAfterSeconds).toBeLessThanOrEqual(wait);
    expect(await rows()).toHaveLength(1);
    // The match list keeps its own timing and its own problems.
    expect(await test.db.query('SELECT next_sync_at, last_problem FROM players')).toEqual(before);

    const fetch = bulkApi();
    expect((await visit(fetch)).problem).toBe(problem);
    expect(fetch).not.toHaveBeenCalled();
    await pass(`${wait} seconds`);
    expect(await visit(fetch)).toMatchObject({ notLoaded: 0, problem: null });
  });

  it('waits up to 30 seconds, not the usual 10', async () => {
    await savePlayer([1]);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await visit(bulkApi());
    expect(timeout).toHaveBeenCalledWith(30_000);
    timeout.mockRestore();
  });
});

describe('answers with nothing usable', () => {
  const damaged = (id: number) => ({ match_id: id, players: 'nonsense' });
  /** Visits long after each wait has passed, and gives how many requests were made in total. */
  const visitOften = async (fetch: ReturnType<typeof bulkApi>, times: number) => {
    for (let i = 0; i < times; i++) {
      await visit(fetch);
      await pass('2 days');
    }
    return fetch.mock.calls.length;
  };

  it('gives up on a match that stays damaged when asked for alone', async () => {
    await savePlayer([1]);
    const fetch = bulkApi(damaged);
    expect(await visit(fetch)).toMatchObject({ notLoaded: 0, withoutData: 1, problem: null });
    await pass('2 days');
    expect(await visitOften(fetch, 5)).toBe(3);
  });

  it.each([
    ['damaged', damaged],
    ['absent', () => null],
  ])('gives up on several %s matches once others have arrived', async (_name, bad) => {
    await savePlayer([1, 2, 3]);
    await visit(bulkApi((id) => (id === 1 ? bulkMatch(id) : bad(id))));
    await pass('2 days');
    expect(await visitOften(bulkApi(bad), 5)).toBe(2);
  });

  it.each<[string, string, (id: number) => unknown]>([
    ['empty', 'EMPTY_ANSWER', () => null],
    ['all damaged', 'UPSTREAM_BAD_DATA', damaged],
  ])('treats an %s answer about new matches as a failure, and waits an hour', async (_name, problem, bad) => {
    await savePlayer(upTo(100));
    const fetch = bulkApi(bad);
    const view = await visit(fetch);
    expect(view).toMatchObject({ notLoaded: 100, withoutData: 0, problem });
    expect(view.retryAfterSeconds).toBeGreaterThan(3500);
    expect(await rows()).toEqual([]);
    await pass('59 minutes');
    await visit(fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
    await pass('1 minute');
    expect(await visit(bulkApi())).toMatchObject({ notLoaded: 0, problem: null });
  });

  it('keeps the good matches when one has an impossible number of souls', async () => {
    await savePlayer([1, 2, 3]);
    const view = await visit(
      bulkApi((id) => {
        const match = bulkMatch(id);
        if (id === 2) match.players[7]!.stats_net_worth[3] = 2_147_483_000;
        return match;
      }),
    );
    expect(view).toMatchObject({ notLoaded: 0, withoutData: 1, standard: { keptUp: { matches: 2 } } });
  });
});

describe('saved numbers', () => {
  it('come straight away, without asking the API or taking a turn', async () => {
    await savePlayer([1]);
    await visit(bulkApi());
    await savePlayer([2]);
    const hanging = vi.fn<typeof fetch>(() => new Promise(() => {}));
    const view = await server(hanging)(PLAYER, { savedOnly: true });
    expect(view).toMatchObject({ notLoaded: 1, canLoadMore: true, standard: { keptUp: { matches: 1 } } });
    expect(hanging).not.toHaveBeenCalled();
    expect(await visit(bulkApi())).toMatchObject({ notLoaded: 0, canLoadMore: false });
  });
});

describe('GraphQL', () => {
  const ask = async (query: string, fetch = bulkApi()) => {
    const response = await createTestApp({ fetch }, undefined, server(fetch)).fetch(
      'http://localhost/graphql',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query }),
      },
    );
    return (await response.json()) as { data?: unknown; errors?: Array<{ message: string }> };
  };

  it('gives the summary', async () => {
    await savePlayer([1]);
    const fields = 'wins matches winPercent sharePercent';
    const mode = `{ keptUp { ${fields} } fellBehind { ${fields} } conclusion }`;
    expect(
      await ask(`{ midGame(accountId: "${PLAYER}") {
        matchesChecked notLoaded withoutData problem retryAfterSeconds canLoadMore standard ${mode} ranked ${mode}
      } }`),
    ).toEqual({
      data: {
        midGame: {
          matchesChecked: 1,
          notLoaded: 0,
          withoutData: 0,
          problem: null,
          retryAfterSeconds: 0,
          canLoadMore: false,
          standard: {
            keptUp: { wins: 1, matches: 1, winPercent: 100, sharePercent: 100 },
            fellBehind: { wins: 0, matches: 0, winPercent: null, sharePercent: 0 },
            conclusion: 'TOO_FEW',
          },
          ranked: {
            keptUp: { wins: 0, matches: 0, winPercent: null, sharePercent: null },
            fellBehind: { wins: 0, matches: 0, winPercent: null, sharePercent: null },
            conclusion: 'NO_MATCHES',
          },
        },
      },
    });
  });

  it('can be asked for only once per query', async () => {
    const fetch = bulkApi();
    const { errors } = await ask(
      '{ a: midGame(accountId: "1") { notLoaded } b: midGame(accountId: "2") { notLoaded } }',
      fetch,
    );
    expect(errors?.[0]?.message).toBe('Ask for midGame only once per query.');
    expect(fetch).not.toHaveBeenCalled();
  });
});

it('upgrades a database from milestone 5 without losing anything', async () => {
  const old = await createTestDatabase();
  try {
    await old.db.query('INSERT INTO players (account_id) VALUES (1)');
    await old.db.query('INSERT INTO matches VALUES (1, 5, 1, 1, 1, 1, 1, 1, 1, 1, 0)');
    await old.db.query(
      `INSERT INTO goals (owner_id, account_id, metric, target, baseline, baseline_matches, created_at)
       VALUES ('owner', 1, 'spm', 2, 1, 5, now())`,
    );
    await old.db.query('DROP TABLE mid_game');
    await old.db.query('ALTER TABLE players DROP next_mid_game_at, DROP mid_game_problem');
    await old.db.query('DELETE FROM schema_migrations WHERE version = 3');
    const upgraded = createDatabase(old.settings);
    expect(await upgraded.query('SELECT * FROM mid_game')).toEqual([]);
    for (const table of ['players', 'matches', 'goals']) {
      expect(await upgraded.query(`SELECT 1 FROM ${table}`)).toHaveLength(1);
    }
    await upgraded.close();
  } finally {
    await old.drop();
  }
});
