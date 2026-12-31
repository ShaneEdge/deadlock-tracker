import { describe, expect, it } from 'vitest';
import type { RawMatch } from '../src/filtering.js';
import { fellBehind, measureMidGame, reachedMidGameEnd, summarizeMidGame } from '../src/midGame.js';
import type { MidGamePlayer, MidGameResult } from '../src/midGame.js';

const match = (changes: Partial<RawMatch> = {}): RawMatch => ({
  match_id: '1',
  match_duration_s: 2400,
  abandoned_time_s: 0,
  player_match_outcome: 1,
  game_mode: 1,
  match_mode: 1,
  net_worth: 42_000,
  player_deaths: 7,
  start_time_s: 1_704_067_200,
  ...changes,
});
const RANKED = { match_mode: 4 };
const KEPT = { own: 6000, enemyTotal: 36_000 };
const BEHIND = { own: 3000, enemyTotal: 36_000 };

/** This many wins out of this many matches. */
const results = (souls: typeof KEPT, wins: number, total: number, mode = {}): MidGameResult[] =>
  Array.from({ length: total }, (_, i) => ({
    ...souls,
    match: match({ ...mode, player_match_outcome: i < wins ? 1 : 2 }),
  }));

describe('fellBehind', () => {
  // The average enemy earned 6,000, so the line is at 5,400.
  it.each([
    [5400, false],
    [5399, true],
    [6000, false],
    [9000, false],
    [0, true],
  ])('with %i souls is %s', (own, expected) => {
    expect(fellBehind({ own, enemyTotal: 36_000 })).toBe(expected);
  });

  it('is exact when the line is not a whole number', () => {
    // 90% of 36,001 / 6 is 5400.15.
    expect(fellBehind({ own: 5400, enemyTotal: 36_001 })).toBe(true);
    expect(fellBehind({ own: 5401, enemyTotal: 36_001 })).toBe(false);
  });
});

describe('reachedMidGameEnd', () => {
  it.each<[string, Partial<RawMatch>, boolean]>([
    ['30:00', { match_duration_s: 1800 }, true],
    ['29:59', { match_duration_s: 1799 }, false],
    ['ranked', RANKED, true],
    ['Street Brawl', { game_mode: 4 }, false],
    ['abandoned', { abandoned_time_s: 1900 }, false],
    ['no result', { player_match_outcome: 0 }, false],
  ])('%s: %s -> %s', (_name, changes, expected) => {
    expect(reachedMidGameEnd(match(changes))).toBe(expected);
  });
});

describe('measureMidGame', () => {
  const player = (id: number, team: string, earned: number): MidGamePlayer => ({
    account_id: id,
    team,
    stats_time_stamp_s: [900, 1200, 1500, 1800, 2100],
    stats_net_worth: [5000, 10_000, 12_000, 10_000 + earned, 40_000],
  });
  const players = () => [
    ...Array.from({ length: 6 }, (_, i) => player(i + 1, 'Team0', 5000 + i)),
    ...Array.from({ length: 6 }, (_, i) => player(i + 11, 'Team1', 6000 + i)),
  ];
  const changed = (index: number, changes: Partial<MidGamePlayer>) =>
    players().map((p, i) => (i === index ? { ...p, ...changes } : p));

  it('uses only souls earned from 20:00 to 30:00, against all six enemies', () => {
    expect(measureMidGame(players(), 1)).toEqual({ own: 5000, enemyTotal: 36_015 });
    expect(measureMidGame(players(), 11)).toEqual({ own: 6000, enemyTotal: 30_015 });
  });

  it("does not need a teammate's samples", () => {
    expect(measureMidGame(changed(1, { stats_net_worth: [] }), 1)).not.toBeNull();
  });

  it.each<[string, MidGamePlayer[]]>([
    ['there are 11 players', players().slice(0, 11)],
    ['the teams are 5 against 7', changed(5, { team: 'Team1' })],
    ['the player opted out, so has ID 0', changed(0, { account_id: 0 })],
    ['a 20:00 sample is missing', changed(0, { stats_time_stamp_s: [900, 1500, 1800, 2100] })],
    ["an enemy's 30:00 sample is missing", changed(7, { stats_net_worth: [1, 2, 3] })],
    ['enemies earned nothing', players().map((p) => (p.team === 'Team1' ? player(p.account_id, 'Team1', 0) : p))],
  ])('gives nothing when %s', (_name, list) => {
    expect(measureMidGame(list, 1)).toBeNull();
  });
});

describe('summarizeMidGame', () => {
  const conclusion = (kept: [number, number], behind: [number, number]) =>
    summarizeMidGame([...results(KEPT, ...kept), ...results(BEHIND, ...behind)]).standard.conclusion;

  it('gives unrounded win rates and how often each happened', () => {
    const { standard } = summarizeMidGame([...results(KEPT, 35, 57), ...results(BEHIND, 6, 28)]);
    expect(standard.keptUp).toMatchObject({ wins: 35, matches: 57 });
    expect(standard.keptUp.winPercent).toBeCloseTo(3500 / 57, 10);
    expect(standard.keptUp.sharePercent).toBeCloseTo(5700 / 85, 10);
    expect(standard.fellBehind.winPercent).toBeCloseTo(600 / 28, 10);
  });

  it('never mixes standard and ranked', () => {
    const { standard, ranked } = summarizeMidGame([
      ...results(KEPT, 15, 19),
      ...results(BEHIND, 2, 20),
      ...results(KEPT, 1, 1, RANKED),
    ]);
    expect(standard.keptUp.matches).toBe(19);
    expect(standard.conclusion).toBe('TOO_FEW');
    expect(ranked.keptUp.matches).toBe(1);
    expect(ranked.fellBehind).toEqual({ wins: 0, matches: 0, winPercent: null, sharePercent: 0 });
  });

  it('needs 20 matches in both groups', () => {
    expect(conclusion([20, 20], [0, 19])).toBe('TOO_FEW');
    expect(conclusion([19, 19], [0, 20])).toBe('TOO_FEW');
    expect(conclusion([20, 20], [0, 20])).toBe('WINS_LESS_COMMON');
  });

  it('only names a difference when it is clear', () => {
    expect(conclusion([12, 20], [10, 20])).toBe('NO_CLEAR_DIFFERENCE'); // 10 points, but too few
    expect(conclusion([550, 1000], [500, 1000])).toBe('NO_CLEAR_DIFFERENCE'); // sure, but only 5 points
    expect(conclusion([600, 1000], [500, 1000])).toBe('WINS_LESS_COMMON'); // exactly 10
    expect(conclusion([4, 20], [16, 20])).toBe('WINS_MORE_COMMON');
    expect(conclusion([20, 20], [20, 20])).toBe('NO_CLEAR_DIFFERENCE');
  });

  it('has no percentages without matches, instead of 0%', () => {
    const { standard } = summarizeMidGame([]);
    expect(standard.conclusion).toBe('NO_MATCHES');
    expect(standard.keptUp).toEqual({ wins: 0, matches: 0, winPercent: null, sharePercent: null });
  });
});
