import { describe, expect, it } from 'vitest';
import type { RawMatch } from '../src/filtering.js';
import { computeWinRates } from '../src/winRates.js';

const match = (changes: Partial<RawMatch> = {}): RawMatch => ({
  match_id: '1',
  match_duration_s: 1800,
  abandoned_time_s: 0,
  player_match_outcome: 1,
  game_mode: 1,
  match_mode: 1,
  net_worth: 42_000,
  player_deaths: 7,
  start_time_s: 1_704_067_200,
  ...changes,
});
const times = (count: number, changes: Partial<RawMatch> = {}) =>
  Array.from({ length: count }, () => match(changes));

const LOSS = { player_match_outcome: 2 };
const RANKED = { match_mode: 4 };
const NONE = { wins: 0, losses: 0, noResult: 0, winPercent: null, smallSample: false };

describe('computeWinRates', () => {
  it('divides wins by wins plus losses, without rounding', () => {
    const { standard } = computeWinRates([...times(13), ...times(11, LOSS)]);
    expect(standard).toMatchObject({ wins: 13, losses: 11, noResult: 0, smallSample: false });
    expect(standard.winPercent).toBeCloseTo(1300 / 24, 10);
  });

  it('keeps standard and ranked apart', () => {
    const rates = computeWinRates([...times(3), ...times(1, { ...RANKED, ...LOSS }), match(RANKED)]);
    expect(rates.standard).toMatchObject({ wins: 3, losses: 0, winPercent: 100 });
    expect(rates.ranked).toMatchObject({ wins: 1, losses: 1, winPercent: 50 });
  });

  it.each([
    ['Street Brawl', { game_mode: 4 }],
    ['another match mode', { match_mode: 2 }],
    ['another game mode in the ranked queue', { game_mode: 9, match_mode: 4 }],
  ])('ignores %s, even without a result', (_name, mode) => {
    const matches = [match(mode), match({ ...mode, player_match_outcome: 0 })];
    expect(computeWinRates(matches)).toEqual({ standard: NONE, ranked: NONE });
  });

  it('uses short and abandoned matches that have a win or loss', () => {
    const matches = [match({ match_duration_s: 300 }), match({ ...LOSS, abandoned_time_s: 400 })];
    expect(computeWinRates(matches).standard).toMatchObject({ wins: 1, losses: 1, noResult: 0 });
  });

  it.each([0, 3, 4, 5, 99])('leaves out outcome %i, and counts it as no result', (outcome) => {
    const matches = [match(RANKED), match({ ...RANKED, player_match_outcome: outcome })];
    expect(computeWinRates(matches).ranked).toMatchObject({ wins: 1, noResult: 1, winPercent: 100 });
  });

  it('has no percentage without a win or loss, but a real 0% with only losses', () => {
    expect(computeWinRates([]).standard).toEqual(NONE);
    expect(computeWinRates([match({ player_match_outcome: 5 })]).standard).toEqual({ ...NONE, noResult: 1 });
    expect(computeWinRates([match(LOSS)]).standard.winPercent).toBe(0);
  });

  it.each([
    [1, true],
    [19, true],
    [20, false],
  ])('with %i results, small sample is %s', (count, smallSample) => {
    const noResults = times(5, { player_match_outcome: 0 }); // these must not add to the sample
    expect(computeWinRates([...times(count), ...noResults]).standard.smallSample).toBe(smallSample);
  });
});
