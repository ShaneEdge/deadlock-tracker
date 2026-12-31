import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../src/db/store.js';
import type { Store } from '../src/db/store.js';
import { createMatchSync } from '../src/syncMatches.js';
import { fakeFetch, sample } from './helpers.js';
import { createTestDatabase } from './testDatabase.js';

let test: Awaited<ReturnType<typeof createTestDatabase>>;
let store: Store;
beforeAll(async () => {
  test = await createTestDatabase();
  store = createStore(test.db);
});
afterAll(() => test.drop());
beforeEach(() => test.db.query('TRUNCATE players, matches, goals, mid_game'));

const PLAYER = 1001;
const match = (id: number, changes: Record<string, unknown> = {}) => ({
  ...sample[0],
  match_id: id,
  ...changes,
});
const matches = (...ids: number[]) => ids.map((id) => match(id));

/** One copy of the server. A second call is a second copy, sharing only the database. */
const server = (fetch: typeof globalThis.fetch) => createMatchSync(store, { fetch });
const sync = (body: unknown, init?: ResponseInit, player = PLAYER) =>
  server(fakeFetch(body, init))(player);

/** Moves the player's clock forward, without waiting. */
const pass = (time: string) =>
  test.db.query('UPDATE players SET next_sync_at = next_sync_at - $1::interval', [time]);

/** Minutes until the next sync is allowed. */
async function minutesLeft() {
  const [row] = await test.db.query(
    'SELECT extract(epoch FROM next_sync_at - now()) / 60 AS minutes FROM players WHERE account_id = $1',
    [PLAYER],
  );
  return Number(row?.minutes);
}

const ids = (history: { matches: Array<{ match_id: number }> }) =>
  history.matches.map((m) => m.match_id).sort((a, b) => a - b);

/** A fetch that answers only when told to. */
function slowFetch(body: unknown) {
  let answer = () => {};
  const waiting = new Promise<void>((resolve) => (answer = resolve));
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    await waiting;
    return new Response(JSON.stringify(body));
  });
  return { fetch, answer };
}

const timeout = () => vi.fn<typeof fetch>().mockRejectedValue(new DOMException('slow', 'TimeoutError'));
const FAILURES: Array<[string, () => typeof fetch]> = [
  ['UPSTREAM_TIMEOUT', timeout],
  ['UPSTREAM_UNAVAILABLE', () => fakeFetch('oops', { status: 500 })],
  ['RATE_LIMITED', () => fakeFetch({}, { status: 429 })],
  ['UPSTREAM_BAD_DATA', () => fakeFetch('<html>')],
  ['UPSTREAM_BAD_DATA', () => fakeFetch([{ nonsense: true }])],
];

describe('saving matches', () => {
  it('creates no duplicates when synced twice', async () => {
    await sync(sample);
    await pass('10 minutes');
    const second = await sync(sample);
    expect(second.matches).toHaveLength(sample.length);
    const [row] = await test.db.query('SELECT count(*) FROM matches');
    expect(Number(row?.count)).toBe(sample.length);
  });

  it('updates a match when any part of its data changed', async () => {
    await sync(matches(1, 2));
    const changes = {
      hero_id: 7,
      start_time: 1_767_000_000,
      match_duration_s: 1234,
      net_worth: 99,
      player_deaths: 8,
      player_match_outcome: 2,
      game_mode: 4,
      match_mode: 2,
      abandoned_time_s: 300,
    };
    for (const [field, value] of Object.entries(changes)) {
      await pass('10 minutes');
      const history = await sync([match(1, { [field]: value }), match(2)]);
      expect(ids(history)).toEqual([1, 2]);
      expect(history.matches.find((m) => m.match_id === 1)).toHaveProperty(field, value);
    }
  });

  it('saves a match once when one answer contains it twice', async () => {
    expect(ids(await sync(matches(1, 1, 2)))).toEqual([1, 2]);
  });

  it('keeps separate rows for two players in the same match', async () => {
    await sync([match(1, { net_worth: 111 })], {}, 1001);
    await sync([match(1, { net_worth: 222 })], {}, 1002);
    expect((await store.loadHistory(1001)).matches[0]?.net_worth).toBe(111);
    expect((await store.loadHistory(1002)).matches[0]?.net_worth).toBe(222);
  });

  it('returns every field exactly as it was sent', async () => {
    const sent = {
      match_id: Number.MAX_SAFE_INTEGER,
      hero_id: 31,
      start_time: 1_767_225_600,
      match_duration_s: 3009,
      net_worth: 2_147_483_647,
      player_deaths: 5,
      player_match_outcome: Number.MAX_SAFE_INTEGER,
      game_mode: -1,
      match_mode: 4,
      abandoned_time_s: null,
    };
    expect((await sync([sent])).matches).toEqual([sent]);
  });

  it('saves nothing when saving fails halfway', async () => {
    await sync(matches(1));
    const before = await store.loadHistory(PLAYER);
    await pass('10 minutes');
    // Matches are written first, then this makes the player's own update fail.
    await test.db.query('ALTER TABLE players ADD CONSTRAINT broken CHECK (last_missing <> 1) NOT VALID');
    try {
      await expect(sync(matches(2))).rejects.toThrow(/broken/);
    } finally {
      await test.db.query('ALTER TABLE players DROP CONSTRAINT broken');
    }
    const after = await store.loadHistory(PLAYER);
    expect(ids(after)).toEqual([1]);
    expect(after.lastUpdatedAt).toEqual(before.lastUpdatedAt);
  });
});

describe('when the Deadlock API may be contacted', () => {
  it('makes one call when two requests arrive together, and answers both', async () => {
    const { fetch, answer } = slowFetch(matches(1));
    const getHistory = server(fetch);
    const both = Promise.all([getHistory(PLAYER), getHistory(PLAYER)]);
    answer();
    expect((await both).map(ids)).toEqual([[1], [1]]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('makes one call when ten servers are asked together', async () => {
    const { fetch, answer } = slowFetch(matches(1));
    const all = Array.from({ length: 10 }, () => server(fetch)(PLAYER));
    // The nine that lost have nothing to show yet, and say so.
    const losers = Promise.all(
      all.map((one) => one.then(() => 'answered', (error: Error) => error.name)),
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await expect(server(fetch)(PLAYER)).rejects.toMatchObject({
      name: 'SyncInProgressError',
      retryAfterSeconds: expect.any(Number),
    });
    answer();
    expect((await losers).filter((result) => result === 'answered').length).toBeGreaterThanOrEqual(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('shows saved matches while another server is syncing', async () => {
    await sync(matches(1));
    await pass('10 minutes');
    const { fetch, answer } = slowFetch(matches(1, 2));
    const first = server(fetch)(PLAYER);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(ids(await server(fetch)(PLAYER))).toEqual([1]);
    answer();
    expect(ids(await first)).toEqual([1, 2]);
  });

  it('waits 10 minutes from the start after a success', async () => {
    const { fetch, answer } = slowFetch(matches(1));
    const getHistory = server(fetch);
    const first = getHistory(PLAYER);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    const reservedUntil = (await store.loadHistory(PLAYER)).nextUpdateAt!; // start + 1 minute
    await new Promise((resolve) => setTimeout(resolve, 50)); // so start and finish differ
    answer();
    const { nextUpdateAt } = await first;
    expect(nextUpdateAt!.getTime() - reservedUntil.getTime()).toBe(9 * 60_000);

    await pass('9 minutes 50 seconds');
    await getHistory(PLAYER);
    expect(fetch).toHaveBeenCalledTimes(1);
    await pass('10 seconds');
    await getHistory(PLAYER);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(FAILURES)('retries 1 minute after %s, not before', async (_code, failing) => {
    await sync(matches(1));
    await pass('10 minutes');
    await server(failing())(PLAYER);

    const fetch = fakeFetch(matches(1, 2));
    await pass('50 seconds');
    expect(ids(await server(fetch)(PLAYER))).toEqual([1]);
    expect(fetch).not.toHaveBeenCalled();
    await pass('10 seconds');
    expect(ids(await server(fetch)(PLAYER))).toEqual([1, 2]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['5', 1],
    ['300', 5],
    ['999999999999999999999999', 60],
    [new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toUTCString(), 60],
  ])('after Retry-After "%s" it waits %i minutes', async (retryAfter, minutes) => {
    const headers = { 'retry-after': retryAfter };
    for (const [body, status] of [[{}, 429], [matches(1), 429], ['', 503]] as const) {
      await sync(body, { status, headers }).catch(() => {});
      expect(await minutesLeft()).toBeCloseTo(minutes, 1);
      await pass('2 hours');
    }
  });

  it('recovers 1 minute after a server crashes during a sync', async () => {
    await sync(matches(1));
    await pass('10 minutes');
    const crashed = slowFetch([]); // never answers, and nothing is recorded
    void server(crashed.fetch)(PLAYER);
    await vi.waitFor(() => expect(crashed.fetch).toHaveBeenCalled());

    const fetch = fakeFetch(matches(1, 2));
    const restarted = server(fetch);
    await pass('50 seconds');
    expect(ids(await restarted(PLAYER))).toEqual([1]);
    expect(fetch).not.toHaveBeenCalled();
    await pass('10 seconds');
    expect(ids(await restarted(PLAYER))).toEqual([1, 2]);
  });

  it.each([
    ['answer', [match(1, { net_worth: 1 }), match(3)]],
    ['failure', 'not a list'],
  ])('ignores the %s of a sync that took over a minute', async (_name, body) => {
    const slow = slowFetch(body);
    const first = server(slow.fetch)(PLAYER);
    await vi.waitFor(() => expect(slow.fetch).toHaveBeenCalled());
    await pass('1 minute');
    const newer = await sync([match(1, { net_worth: 2 })]);
    slow.answer();
    expect(await first).toMatchObject({
      matches: newer.matches,
      problem: null,
      lastUpdatedAt: newer.lastUpdatedAt,
      nextUpdateAt: newer.nextUpdateAt,
    });
  });

  it('does not let one player hold up another', async () => {
    const { fetch } = slowFetch([]);
    void server(fetch)(1002);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(ids(await sync(matches(1)))).toEqual([1]);
  });
});

describe('failed syncs', () => {
  it.each(FAILURES)('keeps the matches and the last updated time after %s', async (code, failing) => {
    const before = await sync(matches(1, 2));
    await pass('10 minutes');
    const after = await server(failing())(PLAYER);
    expect(ids(after)).toEqual([1, 2]);
    expect(after.problem).toBe(code);
    expect(after.lastUpdatedAt).toEqual(before.lastUpdatedAt);
  });

  it.each(FAILURES)('gives an error and a wait time for %s when nothing is saved', async (code, failing) => {
    const fetch = vi.fn(failing());
    const getHistory = server(fetch);
    for (let load = 1; load <= 2; load += 1) {
      const error = await getHistory(PLAYER).catch((e: unknown) => e);
      expect(error).toMatchObject({ code });
      const { retryAfterSeconds } = error as { retryAfterSeconds: number };
      expect(retryAfterSeconds).toBeGreaterThan(50);
      expect(retryAfterSeconds).toBeLessThanOrEqual(60);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await store.loadHistory(PLAYER)).lastUpdatedAt).toBeNull();
  });

  it('treats an empty answer as a failure only when there are saved matches', async () => {
    const empty = await sync([]);
    expect(empty).toMatchObject({ matches: [], problem: null, lastUpdatedAt: expect.any(Date) });
    await pass('10 minutes');
    const before = await sync(matches(1));
    await pass('10 minutes');
    const after = await sync([]);
    expect(ids(after)).toEqual([1]);
    expect(after).toMatchObject({ problem: 'EMPTY_ANSWER', lastUpdatedAt: before.lastUpdatedAt });
    expect(await minutesLeft()).toBeCloseTo(1, 1);
  });

  it('uses an older copy only to fill gaps', async () => {
    const before = await sync([match(1, { net_worth: 500 })]);
    await pass('10 minutes');
    const after = await sync([match(1, { net_worth: 400 }), match(2)], { status: 429 });
    expect(ids(after)).toEqual([1, 2]);
    expect(after.matches.find((m) => m.match_id === 1)?.net_worth).toBe(500);
    expect(after).toMatchObject({ problem: 'STALE_COPY', lastUpdatedAt: before.lastUpdatedAt });
  });

  it('shows an older copy when nothing else is saved', async () => {
    const history = await sync(matches(1), { status: 429 });
    expect(ids(history)).toEqual([1]);
    expect(history).toMatchObject({ problem: 'STALE_COPY', lastUpdatedAt: null });
  });

  it.each([...FAILURES, ['EMPTY_ANSWER', () => fakeFetch([])] as (typeof FAILURES)[number]])(
    'forgets damaged matches from an older answer after %s',
    async (problem, failing) => {
      const damaged = match(2, { net_worth: 'broken' });
      expect((await sync([match(1), damaged])).skippedInvalid).toBe(1);
      await pass('10 minutes');
      expect(await server(failing())(PLAYER)).toMatchObject({ problem, skippedInvalid: 0 });
    },
  );

  it('still reports damaged matches that came with an older copy', async () => {
    const damaged = match(2, { net_worth: 'broken' });
    expect(await sync([match(1), damaged], { status: 429 })).toMatchObject({ skippedInvalid: 1 });
  });

  it('clears the problem after a success', async () => {
    await sync(matches(1), { status: 429 });
    await pass('1 minute');
    expect(await sync(matches(1))).toMatchObject({ problem: null, lastUpdatedAt: expect.any(Date) });
  });
});

describe('answers with matches missing', () => {
  it('keeps every match, still updates, and reports how many were absent', async () => {
    const before = await sync(matches(1, 2, 3));
    expect(before.missing).toBe(0);
    await pass('10 minutes');
    const after = await sync([match(3, { net_worth: 5 }), match(4)]);
    expect(ids(after)).toEqual([1, 2, 3, 4]);
    expect(after.matches.find((m) => m.match_id === 3)?.net_worth).toBe(5);
    expect(after).toMatchObject({ missing: 2, problem: null });
    expect(after.lastUpdatedAt!.getTime()).toBeGreaterThan(before.lastUpdatedAt!.getTime());
  });

  it('keeps working when the API never returns them', async () => {
    let last = await sync(matches(1, 2));
    for (let i = 3; i < 6; i += 1) {
      await pass('10 minutes');
      const next = await sync(matches(2, i));
      expect(next.problem).toBeNull();
      expect(next.lastUpdatedAt!.getTime()).toBeGreaterThan(last.lastUpdatedAt!.getTime());
      last = next;
    }
    expect(ids(last)).toEqual([1, 2, 3, 4, 5]);
  });

  it('does not replace a saved match with a damaged one', async () => {
    const before = await sync(matches(1, 2));
    await pass('10 minutes');
    const after = await sync([match(1, { net_worth: 'broken' }), match(2)]);
    expect(after.matches).toHaveLength(2);
    expect(after.matches).toEqual(expect.arrayContaining(before.matches));
    // The API did send it, so it is damaged, not absent.
    expect(after).toMatchObject({ skippedInvalid: 1, missing: 0 });
  });

  it('counts damaged and absent matches separately', async () => {
    await sync(matches(1, 2, 3, 4));
    await pass('10 minutes');
    const after = await sync([match(1, { net_worth: 'broken' }), match(2)]);
    expect(after).toMatchObject({ skippedInvalid: 1, missing: 2 });
  });

  // Each unreadable ID might be one of the saved matches, so only the rest are surely absent.
  it.each([
    [1, 2],
    [2, 1],
    [3, 0],
    [5, 0],
  ])('with %i unreadable IDs and 3 matches unaccounted for, reports %i as absent', async (unreadable, missing) => {
    await sync(matches(1, 2, 3, 4));
    await pass('10 minutes');
    const broken = [null, 'x', -1, 1.5, undefined].slice(0, unreadable);
    const after = await sync([match(4), ...broken.map((match_id) => ({ ...sample[0], match_id }))]);
    expect(ids(after)).toEqual([1, 2, 3, 4]);
    expect(after).toMatchObject({ skippedInvalid: unreadable, missing });
  });
});
