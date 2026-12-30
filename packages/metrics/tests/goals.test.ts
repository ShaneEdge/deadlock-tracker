import { describe, it, expect } from 'vitest';
import { computeBaseline, computeGoalProgress, validateGoalTarget } from '../src/goals.js';
import type { RawMatch, CountedMatch } from '../src/filtering.js';

// Each match is spaced 1 hour apart so sort order == index order.
// Higher index = more recent match.
function makeCountedMatch(overrides: Partial<RawMatch> = {}, index = 0): CountedMatch {
  const started_at = new Date(Date.UTC(2024, 0, 1) + index * 3_600_000).toISOString();
  return {
    counted: true,
    match: {
      match_id: index,
      match_duration_s: 1800,
      abandoned_time_s: null,
      player_match_outcome: 1,
      game_mode: 2,
      net_worth: 42_000,
      player_deaths: 7,
      started_at,
      ...overrides,
    },
  };
}

function makeCountedMatches(
  count: number,
  overrides: Partial<RawMatch> = {},
  startIndex = 0,
): CountedMatch[] {
  return Array.from({ length: count }, (_, i) => makeCountedMatch(overrides, startIndex + i));
}

// ─── validateGoalTarget ────────────────────────────────────────────────────

describe('validateGoalTarget', () => {
  it('accepts an SPM target higher than the baseline', () => {
    expect(() => validateGoalTarget('spm', 1200, 1500)).not.toThrow();
  });

  it('rejects an SPM target lower than the baseline', () => {
    expect(() => validateGoalTarget('spm', 1200, 1000)).toThrow();
  });

  it('accepts a deaths_per_10 target lower than the baseline', () => {
    expect(() => validateGoalTarget('deaths_per_10', 3.0, 2.0)).not.toThrow();
  });

  it('rejects a deaths_per_10 target higher than the baseline', () => {
    expect(() => validateGoalTarget('deaths_per_10', 2.0, 3.0)).toThrow();
  });
});

// ─── computeBaseline ──────────────────────────────────────────────────────

describe('computeBaseline', () => {
  it('throws with fewer than 5 counted matches', () => {
    expect(() => computeBaseline('spm', makeCountedMatches(4))).toThrow();
  });

  it('computes a pooled baseline from exactly 5 matches', () => {
    // 42,000 net_worth / 35 min = 1,200 SPM
    const result = computeBaseline(
      'spm',
      makeCountedMatches(5, { net_worth: 42_000, match_duration_s: 2100 }),
    );
    expect(result).toBeCloseTo(1200, 1);
  });

  it('uses at most the latest 20 matches and ignores older ones', () => {
    // Indices 0-4 (old5) have absurdly high net worth.
    // Indices 5-24 (recent20) are normal. Baseline must reflect only the last 20.
    const old5 = makeCountedMatches(5, { net_worth: 999_999, match_duration_s: 1800 }, 0);
    const recent20 = makeCountedMatches(20, { net_worth: 42_000, match_duration_s: 1800 }, 5);
    const result = computeBaseline('spm', [...old5, ...recent20]);
    expect(result).toBeCloseTo(1400, 1); // 42000 / 30 min = 1,400 SPM
  });

  it('gives the correct baseline when input arrives newest-first', () => {
    const old5 = makeCountedMatches(5, { net_worth: 999_999, match_duration_s: 1800 }, 0);
    const recent20 = makeCountedMatches(20, { net_worth: 42_000, match_duration_s: 1800 }, 5);
    const newestFirst = [...old5, ...recent20].reverse(); // index 24 … 0
    const result = computeBaseline('spm', newestFirst);
    expect(result).toBeCloseTo(1400, 1);
  });

  it('gives the correct baseline when input is shuffled', () => {
    const old5 = makeCountedMatches(5, { net_worth: 999_999, match_duration_s: 1800 }, 0);
    const recent20 = makeCountedMatches(20, { net_worth: 42_000, match_duration_s: 1800 }, 5);
    // Scatter old matches into the middle of the recent ones
    const shuffled = [...recent20.slice(0, 10), ...old5, ...recent20.slice(10)];
    const result = computeBaseline('spm', shuffled);
    expect(result).toBeCloseTo(1400, 1);
  });

  it('does not mutate the caller\'s array', () => {
    const matches = makeCountedMatches(5, { net_worth: 42_000, match_duration_s: 2100 });
    const before = matches.map((m) => m.match.started_at);
    computeBaseline('spm', matches);
    expect(matches.map((m) => m.match.started_at)).toEqual(before);
  });
});

// ─── computeGoalProgress ──────────────────────────────────────────────────

describe('computeGoalProgress', () => {
  it('returns not_enough_matches when fewer than 4 matches are played', () => {
    const result = computeGoalProgress('spm', 1200, 1500, makeCountedMatches(3));
    expect(result.status).toBe('not_enough_matches');
    if (result.status === 'not_enough_matches') expect(result.matchesPlayed).toBe(3);
  });

  it('shows progress with 4 or more matches (owner confirmed: > 3 is enough)', () => {
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeCountedMatches(4, { net_worth: 42_000, match_duration_s: 1800 }),
    );
    expect(result.status).not.toBe('not_enough_matches');
  });

  it('computes 50% progress for SPM — higher is better (spec formula)', () => {
    // baseline=1200, target=1500, need current=1350 → (1350−1200)/(1500−1200) = 50%
    // 1350 SPM in 1800 s (30 min) → net_worth = 1350 × 30 = 40,500
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeCountedMatches(10, { net_worth: 40_500, match_duration_s: 1800 }),
    );
    expect(result.status).not.toBe('not_enough_matches');
    if (result.status !== 'not_enough_matches') expect(result.progressPercent).toBeCloseTo(50, 1);
  });

  it('computes 50% progress for deaths_per_10 — lower is better, negatives cancel (spec formula)', () => {
    // baseline=3.0, target=2.0, need current=2.5
    // (2.5−3.0)/(2.0−3.0) = −0.5/−1.0 = 50%
    // 2.5 d/10min in 1200 s (2 ten-min units) → deaths = 2.5 × 2 = 5
    const result = computeGoalProgress(
      'deaths_per_10', 3.0, 2.0,
      makeCountedMatches(10, { player_deaths: 5, match_duration_s: 1200 }),
    );
    expect(result.status).not.toBe('not_enough_matches');
    if (result.status !== 'not_enough_matches') expect(result.progressPercent).toBeCloseTo(50, 1);
  });

  it('clamps progress to 0% when current is worse than baseline', () => {
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeCountedMatches(10, { net_worth: 5_000, match_duration_s: 1800 }), // ~167 SPM
    );
    expect(result.status).not.toBe('not_enough_matches');
    if (result.status !== 'not_enough_matches') expect(result.progressPercent).toBe(0);
  });

  it('clamps progress to 100% when current exceeds the target', () => {
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeCountedMatches(10, { net_worth: 100_000, match_duration_s: 1800 }), // ~3333 SPM
    );
    expect(result.status).not.toBe('not_enough_matches');
    if (result.status !== 'not_enough_matches') expect(result.progressPercent).toBe(100);
  });

  it('marks goal complete when target is reached with 10+ matches', () => {
    // 54,000 net_worth in 1800 s = 1,800 SPM ≥ target of 1,500
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeCountedMatches(10, { net_worth: 54_000, match_duration_s: 1800 }),
    );
    expect(result.status).toBe('complete');
  });

  it('stays in_progress with 9 matches even when target is reached', () => {
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeCountedMatches(9, { net_worth: 54_000, match_duration_s: 1800 }),
    );
    expect(result.status).toBe('in_progress');
  });

  it('uses only the latest 10 matches when more than 10 are provided', () => {
    // Indices 0-9 (old10) have terrible SPM; indices 10-19 (recent10) are great.
    const old10 = makeCountedMatches(10, { net_worth: 1_000, match_duration_s: 1800 }, 0);
    const recent10 = makeCountedMatches(10, { net_worth: 54_000, match_duration_s: 1800 }, 10);
    const result = computeGoalProgress('spm', 1200, 1500, [...old10, ...recent10]);
    expect(result.status).toBe('complete');
    if (result.status !== 'not_enough_matches') expect(result.currentValue).toBeCloseTo(1800, 0);
  });

  it('uses the latest 10 when input arrives newest-first', () => {
    const old10 = makeCountedMatches(10, { net_worth: 1_000, match_duration_s: 1800 }, 0);
    const recent10 = makeCountedMatches(10, { net_worth: 54_000, match_duration_s: 1800 }, 10);
    const newestFirst = [...recent10, ...old10]; // index 19 … 0
    const result = computeGoalProgress('spm', 1200, 1500, newestFirst);
    expect(result.status).toBe('complete');
    if (result.status !== 'not_enough_matches') expect(result.currentValue).toBeCloseTo(1800, 0);
  });

  it('uses the latest 10 when input is shuffled (old and recent interleaved)', () => {
    const old10 = makeCountedMatches(10, { net_worth: 1_000, match_duration_s: 1800 }, 0);
    const recent10 = makeCountedMatches(10, { net_worth: 54_000, match_duration_s: 1800 }, 10);
    // Interleave: old[0], recent[0], old[1], recent[1], ...
    const interleaved = old10.flatMap((m, i) => [m, recent10[i]!]);
    const result = computeGoalProgress('spm', 1200, 1500, interleaved);
    expect(result.status).toBe('complete');
    if (result.status !== 'not_enough_matches') expect(result.currentValue).toBeCloseTo(1800, 0);
  });

  it('does not mutate the caller\'s array', () => {
    const matches = makeCountedMatches(10, { net_worth: 54_000, match_duration_s: 1800 });
    const before = matches.map((m) => m.match.started_at);
    computeGoalProgress('spm', 1200, 1500, matches);
    expect(matches.map((m) => m.match.started_at)).toEqual(before);
  });
});
