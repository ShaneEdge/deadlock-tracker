import { describe, it, expect } from 'vitest';
import { computeBaseline, computeGoalProgress, validateGoalTarget } from '../src/goals.js';
import type { RawMatch } from '../src/filtering.js';

function makeMatch(overrides: Partial<RawMatch> = {}): RawMatch {
  return {
    match_id: Math.random().toString(),
    match_duration_s: 1800,
    abandoned_time_s: null,
    player_match_outcome: 1,
    game_mode: 2,
    net_worth: 42_000,
    player_deaths: 7,
    started_at: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeMatches(count: number, overrides: Partial<RawMatch> = {}): RawMatch[] {
  return Array.from({ length: count }, (_, i) => makeMatch({ match_id: i, ...overrides }));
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
    expect(() => computeBaseline('spm', makeMatches(4))).toThrow();
  });

  it('computes a pooled baseline from exactly 5 matches', () => {
    // 42,000 net_worth / 35 min = 1,200 SPM
    const result = computeBaseline('spm', makeMatches(5, { net_worth: 42_000, match_duration_s: 2100 }));
    expect(result).toBeCloseTo(1200, 1);
  });

  it('uses at most the latest 20 matches and ignores older ones', () => {
    // First 5 matches have absurdly high net worth — if used they'd skew the baseline.
    // Last 20 matches are normal. Baseline should reflect only the last 20.
    const old5 = makeMatches(5, { net_worth: 999_999, match_duration_s: 1800 });
    const recent20 = makeMatches(20, { net_worth: 42_000, match_duration_s: 1800 }); // 42000/30 = 1400 SPM
    const result = computeBaseline('spm', [...old5, ...recent20]);
    expect(result).toBeCloseTo(1400, 1);
  });
});

// ─── computeGoalProgress ──────────────────────────────────────────────────

describe('computeGoalProgress', () => {
  it('returns not_enough_matches when fewer than 4 matches are played', () => {
    const result = computeGoalProgress('spm', 1200, 1500, makeMatches(3));
    expect(result.status).toBe('not_enough_matches');
    if (result.status === 'not_enough_matches') expect(result.matchesPlayed).toBe(3);
  });

  it('shows progress with 4 or more matches (owner confirmed: > 3 is enough)', () => {
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeMatches(4, { net_worth: 42_000, match_duration_s: 1800 }),
    );
    expect(result.status).not.toBe('not_enough_matches');
  });

  it('computes 50% progress for SPM — higher is better (spec formula)', () => {
    // baseline=1200, target=1500, need current=1350 → (1350−1200)/(1500−1200) = 50%
    // 1350 SPM in 1800 s (30 min) → net_worth = 1350 × 30 = 40,500
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeMatches(10, { net_worth: 40_500, match_duration_s: 1800 }),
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
      makeMatches(10, { player_deaths: 5, match_duration_s: 1200 }),
    );
    expect(result.status).not.toBe('not_enough_matches');
    if (result.status !== 'not_enough_matches') expect(result.progressPercent).toBeCloseTo(50, 1);
  });

  it('clamps progress to 0% when current is worse than baseline', () => {
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeMatches(10, { net_worth: 5_000, match_duration_s: 1800 }), // ~167 SPM
    );
    expect(result.status).not.toBe('not_enough_matches');
    if (result.status !== 'not_enough_matches') expect(result.progressPercent).toBe(0);
  });

  it('clamps progress to 100% when current exceeds the target', () => {
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeMatches(10, { net_worth: 100_000, match_duration_s: 1800 }), // ~3333 SPM
    );
    expect(result.status).not.toBe('not_enough_matches');
    if (result.status !== 'not_enough_matches') expect(result.progressPercent).toBe(100);
  });

  it('marks goal complete when target is reached with 10+ matches', () => {
    // 54,000 net_worth in 1800 s = 1,800 SPM ≥ target of 1,500
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeMatches(10, { net_worth: 54_000, match_duration_s: 1800 }),
    );
    expect(result.status).toBe('complete');
  });

  it('stays in_progress with 9 matches even when target is reached', () => {
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeMatches(9, { net_worth: 54_000, match_duration_s: 1800 }),
    );
    expect(result.status).toBe('in_progress');
  });

  it('uses only the latest 10 matches when more than 10 are provided', () => {
    // First 10 have terrible SPM; last 10 are great — current value should reflect the latest.
    const old10 = makeMatches(10, { net_worth: 1_000, match_duration_s: 1800 }); // ~33 SPM
    const recent10 = makeMatches(10, { net_worth: 54_000, match_duration_s: 1800 }); // 1,800 SPM
    const result = computeGoalProgress('spm', 1200, 1500, [...old10, ...recent10]);
    expect(result.status).toBe('complete');
    if (result.status !== 'not_enough_matches') expect(result.currentValue).toBeCloseTo(1800, 0);
  });
});
