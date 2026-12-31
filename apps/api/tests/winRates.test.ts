import { expect, it } from 'vitest';
import { createTestApp, fakeFetch, sample } from './helpers.js';

const row = (id: number, changes: Record<string, unknown>) => ({
  ...sample[0],
  match_id: id,
  game_mode: 1,
  match_mode: 1,
  player_match_outcome: 1,
  ...changes,
});

it.each([1, 1000])('uses all matches with limit %i, and asks the Deadlock API once', async (limit) => {
  const fetch = fakeFetch([
    row(1, {}),
    row(2, { match_duration_s: 300 }),
    row(3, { player_match_outcome: 2, abandoned_time_s: 200 }),
    row(4, { player_match_outcome: 5 }),
    row(5, { match_mode: 4, player_match_outcome: 2 }),
    row(6, { game_mode: 4 }),
  ]);
  const response = await createTestApp({ fetch }).fetch('http://localhost/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query: `query ($limit: Int) {
        matchHistory(accountId: "1", limit: $limit) {
          winRates {
            standard { wins losses noResult winPercent smallSample }
            ranked { wins losses noResult winPercent smallSample }
          }
        }
      }`,
      variables: { limit },
    }),
  });
  expect(await response.json()).toEqual({
    data: {
      matchHistory: {
        winRates: {
          standard: { wins: 2, losses: 1, noResult: 1, winPercent: 200 / 3, smallSample: true },
          ranked: { wins: 0, losses: 1, noResult: 0, winPercent: 0, smallSample: true },
        },
      },
    },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});
