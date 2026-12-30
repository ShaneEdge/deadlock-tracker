import { describe, expect, it, vi } from 'vitest';
import { createGraphqlApp } from '../src/graphql.js';
import { toMatchViews, toOutcome } from '../src/matchHistory.js';
import { fakeFetch, sample } from './helpers.js';

const QUERY = /* GraphQL */ `
  query ($accountId: ID!, $limit: Int) {
    matchHistory(accountId: $accountId, limit: $limit) {
      accountId
      totalMatches
      skippedInvalid
      stale
      matches {
        id
        startedAt
        mode
        outcome
        spm
        deathsPer10
        counted
        exclusionReasons
      }
    }
  }
`;

interface Result {
  data?: {
    matchHistory: {
      totalMatches: number;
      stale: boolean;
      matches: Array<Record<string, unknown>>;
    };
  } | null;
  errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
}

async function run(fetch: typeof globalThis.fetch, variables: Record<string, unknown> = {}) {
  const response = await createGraphqlApp({ fetch }).fetch('http://localhost/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { accountId: '1001', ...variables } }),
  });
  return (await response.json()) as Result;
}

describe('matchHistory', () => {
  it('returns every kind of sample match with the right mode, outcome and reasons', async () => {
    const { data, errors } = await run(fakeFetch(sample));
    expect(errors).toBeUndefined();
    const rows = data?.matchHistory.matches.map((m) => [m.id, m.mode, m.outcome, m.exclusionReasons]);
    expect(rows).toEqual([
      ['9009', 'STANDARD', 'WIN', []],
      ['9008', 'STANDARD', 'LOSS', []],
      ['9007', 'RANKED', 'WIN', []],
      ['9006', 'OTHER', 'LOSS', ['invalid_game_mode']],
      ['9005', 'OTHER', 'LOSS', ['short_match', 'invalid_game_mode']],
      ['9004', 'STANDARD', 'PENALIZED', ['abandoned', 'invalid_outcome']],
      ['9003', 'STANDARD', 'NOT_SCORED', ['invalid_outcome']],
      ['9002', 'STANDARD', 'NOT_SCORED', ['short_match', 'invalid_outcome']],
      ['9001', 'STANDARD', 'UNKNOWN', ['invalid_outcome']],
    ]);
    expect(data?.matchHistory.matches.map((m) => m.counted)).toEqual([
      true, true, true, false, false, false, false, false, false,
    ]);
  });

  it('returns unrounded stats and a UTC date', async () => {
    const { data } = await run(fakeFetch(sample));
    const match = data?.matchHistory.matches[0];
    expect(match?.spm).toBeCloseTo(76_311 / (3009 / 60), 8);
    expect(match?.deathsPer10).toBeCloseTo(5 / (3009 / 600), 8);
    expect(match?.startedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('sorts newest first even if the API does not', async () => {
    const { data } = await run(fakeFetch([...sample].reverse()));
    expect(data?.matchHistory.matches[0]?.id).toBe('9009');
    expect(data?.matchHistory.matches.at(-1)?.id).toBe('9001');
  });

  it('gives null stats, not an error, for a match with no duration', async () => {
    const { data, errors } = await run(fakeFetch([{ ...sample[0], match_duration_s: 0 }]));
    expect(errors).toBeUndefined();
    expect(data?.matchHistory.matches[0]).toMatchObject({ spm: null, deathsPer10: null });
  });

  it('returns an empty list when the player has no matches', async () => {
    const { data, errors } = await run(fakeFetch([]));
    expect(errors).toBeUndefined();
    expect(data?.matchHistory).toMatchObject({ totalMatches: 0, matches: [] });
  });

  it('passes on the stale flag', async () => {
    const { data } = await run(fakeFetch(sample, { status: 429 }));
    expect(data?.matchHistory.stale).toBe(true);
  });
});

describe('outcome names', () => {
  it.each([
    [0, 'UNKNOWN'],
    [1, 'WIN'],
    [2, 'LOSS'],
    [3, 'PENALIZED'],
    [4, 'PENALIZED_PARTY'],
    [5, 'NOT_SCORED'],
    [99, 'UNKNOWN'],
  ])('%i is %s', async (value, name) => {
    expect(toOutcome(value)).toBe(name);
    const { data, errors } = await run(fakeFetch([{ ...sample[0], player_match_outcome: value }]));
    expect(errors).toBeUndefined();
    expect(data?.matchHistory.matches[0]?.outcome).toBe(name);
  });
});

describe('limit', () => {
  const many = Array.from({ length: 1001 }, (_, i) => ({ ...sample[0], match_id: i + 1 }));

  it.each([
    [1, 1],
    [1000, 1000],
    [undefined, 20],
    [null, 20],
  ])('limit %s returns %i matches and still reports the total', async (limit, expected) => {
    const { data, errors } = await run(fakeFetch(many), { limit });
    expect(errors).toBeUndefined();
    expect(data?.matchHistory.matches).toHaveLength(expected);
    expect(data?.matchHistory.totalMatches).toBe(1001);
  });

  it.each([0, -1, 1001])('rejects %i without calling the API', async (limit) => {
    const fetch = fakeFetch(sample);
    const { errors } = await run(fetch, { limit });
    expect(errors?.[0]?.message).toBe(`limit must be between 1 and 1000, got ${limit}`);
    expect(errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('accountId', () => {
  it.each(['', 'abc', '0', '-5', '1.5', '4294967296', '76561190000000000'])(
    'rejects "%s" without calling the API',
    async (accountId) => {
      const fetch = fakeFetch(sample);
      const { errors } = await run(fetch, { accountId });
      expect(errors?.[0]?.message).toMatch(/accountId must be a SteamID3 number/);
      expect(errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});

describe('errors', () => {
  it.each([
    ['RATE_LIMITED', fakeFetch({}, { status: 429, headers: { 'retry-after': '30' } })],
    ['UPSTREAM_UNAVAILABLE', fakeFetch('secret stack trace', { status: 500 })],
    ['UPSTREAM_BAD_DATA', fakeFetch('<html>secret</html>')],
    [
      'UPSTREAM_TIMEOUT',
      vi.fn<typeof fetch>().mockRejectedValue(new DOMException('secret', 'TimeoutError')),
    ],
  ])('returns %s without leaking details', async (code, fetch) => {
    const result = await run(fetch);
    expect(result.errors?.[0]?.extensions?.code).toBe(code);
    expect(JSON.stringify(result)).not.toMatch(/secret|stack/);
  });

  it('includes the wait time when rate limited', async () => {
    const { errors } = await run(fakeFetch({}, { status: 429, headers: { 'retry-after': '30' } }));
    expect(errors?.[0]?.extensions?.retryAfterSeconds).toBe(30);
  });
});

describe('toMatchViews', () => {
  it('does not change the list it is given', () => {
    const input = [
      { match_id: 1, start_time: 1_767_000_000 },
      { match_id: 2, start_time: 1_767_100_000 },
    ].map((m) => ({
      ...m,
      hero_id: 1,
      match_duration_s: 1800,
      net_worth: 1,
      player_deaths: 0,
      player_match_outcome: 1,
      game_mode: 1,
      match_mode: 1,
      abandoned_time_s: 0,
    }));
    expect(toMatchViews(input).map((m) => m.id)).toEqual(['2', '1']);
    expect(input.map((m) => m.match_id)).toEqual([1, 2]);
  });
});
