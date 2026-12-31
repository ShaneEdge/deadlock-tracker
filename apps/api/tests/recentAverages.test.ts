import { describe, expect, it } from 'vitest';
import { createGraphqlApp } from '../src/graphql.js';
import { fakeFetch, sample } from './helpers.js';

const DAY = 86_400;
const START = 1_767_225_600;

/** A match `daysAgo` days before the newest one. Counts unless told otherwise. */
function match(daysAgo: number, changes: Record<string, unknown> = {}) {
  return {
    ...sample[0],
    match_id: 5000 - daysAgo,
    start_time: START - daysAgo * DAY,
    game_mode: 1,
    match_mode: 1,
    player_match_outcome: 1,
    abandoned_time_s: 0,
    match_duration_s: 1800,
    net_worth: 30_000,
    player_deaths: 6,
    ...changes,
  };
}

async function averages(rows: unknown[], limit = 20) {
  const response = await createGraphqlApp({ fetch: fakeFetch(rows) }).fetch('http://localhost/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query: `query ($limit: Int) {
        matchHistory(accountId: "1", limit: $limit) {
          recentAverages { matchesUsed spm deathsPer10 }
        }
      }`,
      variables: { limit },
    }),
  });
  const { data } = (await response.json()) as {
    data: {
      matchHistory: {
        recentAverages: { matchesUsed: number; spm: number | null; deathsPer10: number | null };
      };
    };
  };
  return data.matchHistory.recentAverages;
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

describe('recentAverages', () => {
  it('pools totals, and does not average the rows', async () => {
    const result = await averages([
      match(0, { net_worth: 30_000, match_duration_s: 25 * 60, player_deaths: 10 }),
      match(1, { net_worth: 60_000, match_duration_s: 40 * 60, player_deaths: 4 }),
    ]);
    expect(result.spm).toBeCloseTo(90_000 / 65, 6); // averaging the rows would give 1350
    expect(result.deathsPer10).toBeCloseTo(14 / 6.5, 6); // averaging the rows would give 2.5
  });

  it('uses only the newest 10 counted matches, whatever order the API sends', async () => {
    const newest = range(0, 10).map((day) => match(day));
    const older = range(10, 15).map((day) => match(day, { net_worth: 900_000, player_deaths: 90 }));
    expect(await averages([...older, ...newest.reverse()])).toEqual({
      matchesUsed: 10,
      spm: 1000,
      deathsPer10: 2,
    });
  });

  it('skips excluded matches and reaches further back to find 10', async () => {
    const excluded = [
      { game_mode: 4 },
      { match_duration_s: 599 },
      { abandoned_time_s: 300 },
      { player_match_outcome: 5 },
    ].map((change, day) => match(day, { net_worth: 900_000, player_deaths: 90, ...change }));
    const counted = range(4, 14).map((day) => match(day));
    expect(await averages([...excluded, ...counted])).toEqual({
      matchesUsed: 10,
      spm: 1000,
      deathsPer10: 2,
    });
  });

  it('does not change with the limit', async () => {
    const rows = range(0, 12).map((day) => match(day, { net_worth: 20_000 + day * 1000 }));
    expect(await averages(rows, 1)).toEqual(await averages(rows, 1000));
    expect((await averages(rows, 1)).matchesUsed).toBe(10);
  });

  it('says how many it used when there are fewer than 10', async () => {
    expect(await averages(range(0, 6).map((day) => match(day)))).toMatchObject({ matchesUsed: 6, spm: 1000 });
  });

  it.each([
    ['no matches', []],
    ['only excluded matches', [match(0, { game_mode: 4 }), match(1, { match_duration_s: 0 })]],
  ])('is empty for %s', async (_name, rows) => {
    expect(await averages(rows)).toEqual({ matchesUsed: 0, spm: null, deathsPer10: null });
  });
});
