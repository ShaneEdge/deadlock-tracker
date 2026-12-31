import { describe, it, expect } from 'vitest';
import {
  compareToStart,
  computeBaseline,
  computeGoalProgress,
  findGoalCompletion,
  validateGoalTarget,
  splitAtGoalCreation,
} from '../src/goals.js';
import type { RawMatch, CountedMatch } from '../src/filtering.js';

// 2024-01-01T00:00:00Z in Unix seconds. Each index step is 1 hour (3,600 s),
// so higher index = more recent match and sort order == index order.
const BASE_S = 1_704_067_200;

function makeCountedMatch(overrides: Partial<RawMatch> = {}, index = 0): CountedMatch {
  return {
    counted: true,
    match: {
      match_id: index,
      match_duration_s: 1800,
      abandoned_time_s: null,
      player_match_outcome: 1,
      game_mode: 1,

      match_mode: 1,
      net_worth: 42_000,
      player_deaths: 7,
      start_time_s: BASE_S + index * 3_600,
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
    const newestFirst = [...old5, ...recent20].reverse();
    const result = computeBaseline('spm', newestFirst);
    expect(result).toBeCloseTo(1400, 1);
  });

  it('gives the correct baseline when input is shuffled', () => {
    const old5 = makeCountedMatches(5, { net_worth: 999_999, match_duration_s: 1800 }, 0);
    const recent20 = makeCountedMatches(20, { net_worth: 42_000, match_duration_s: 1800 }, 5);
    const shuffled = [...recent20.slice(0, 10), ...old5, ...recent20.slice(10)];
    const result = computeBaseline('spm', shuffled);
    expect(result).toBeCloseTo(1400, 1);
  });

  it('does not mutate the caller\'s array', () => {
    const matches = makeCountedMatches(5, { net_worth: 42_000, match_duration_s: 2100 });
    const before = matches.map((m) => m.match.start_time_s);
    computeBaseline('spm', matches);
    expect(matches.map((m) => m.match.start_time_s)).toEqual(before);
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
      makeCountedMatches(10, { net_worth: 5_000, match_duration_s: 1800 }),
    );
    expect(result.status).not.toBe('not_enough_matches');
    if (result.status !== 'not_enough_matches') expect(result.progressPercent).toBe(0);
  });

  it('clamps progress to 100% when current exceeds the target', () => {
    const result = computeGoalProgress(
      'spm', 1200, 1500,
      makeCountedMatches(10, { net_worth: 100_000, match_duration_s: 1800 }),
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
    const old10 = makeCountedMatches(10, { net_worth: 1_000, match_duration_s: 1800 }, 0);
    const recent10 = makeCountedMatches(10, { net_worth: 54_000, match_duration_s: 1800 }, 10);
    const result = computeGoalProgress('spm', 1200, 1500, [...old10, ...recent10]);
    expect(result.status).toBe('complete');
    if (result.status !== 'not_enough_matches') expect(result.currentValue).toBeCloseTo(1800, 0);
  });

  it('uses the latest 10 when input arrives newest-first', () => {
    const old10 = makeCountedMatches(10, { net_worth: 1_000, match_duration_s: 1800 }, 0);
    const recent10 = makeCountedMatches(10, { net_worth: 54_000, match_duration_s: 1800 }, 10);
    const newestFirst = [...recent10, ...old10];
    const result = computeGoalProgress('spm', 1200, 1500, newestFirst);
    expect(result.status).toBe('complete');
    if (result.status !== 'not_enough_matches') expect(result.currentValue).toBeCloseTo(1800, 0);
  });

  it('uses the latest 10 when input is shuffled (old and recent interleaved)', () => {
    const old10 = makeCountedMatches(10, { net_worth: 1_000, match_duration_s: 1800 }, 0);
    const recent10 = makeCountedMatches(10, { net_worth: 54_000, match_duration_s: 1800 }, 10);
    const interleaved = old10.flatMap((m, i) => [m, recent10[i]!]);
    const result = computeGoalProgress('spm', 1200, 1500, interleaved);
    expect(result.status).toBe('complete');
    if (result.status !== 'not_enough_matches') expect(result.currentValue).toBeCloseTo(1800, 0);
  });

  it('does not mutate the caller\'s array', () => {
    const matches = makeCountedMatches(10, { net_worth: 54_000, match_duration_s: 1800 });
    const before = matches.map((m) => m.match.start_time_s);
    computeGoalProgress('spm', 1200, 1500, matches);
    expect(matches.map((m) => m.match.start_time_s)).toEqual(before);
  });
});

// ─── findGoalCompletion ───────────────────────────────────────────────────

describe('findGoalCompletion', () => {
  /** One 30-minute match per number, each with that many souls per minute. */
  const played = (...spms: number[]) =>
    spms.map((spm, i) => makeCountedMatch({ net_worth: spm * 30, match_duration_s: 1800 }, i));
  const times = (count: number, spm: number) => Array<number>(count).fill(spm);

  it('remembers a goal met at match 12, even after slipping by match 15', () => {
    // Matches 3-12 are the first run of 10 that averages 1,400.
    const matches = played(1000, 1000, ...times(10, 1400), 500, 500, 500);
    expect(computeGoalProgress('spm', 1290, 1400, matches).status).toBe('in_progress');
    const met = findGoalCompletion('spm', 1290, 1400, matches);
    expect(met?.match.match.match_id).toBe(11);
    expect(met?.value).toBeCloseTo(1400, 6);
  });

  it('needs 10 matches', () => {
    expect(findGoalCompletion('spm', 1290, 1400, played(...times(9, 2000)))).toBeNull();
    expect(findGoalCompletion('spm', 1290, 1400, played(...times(10, 2000)))).not.toBeNull();
  });

  it('gives null when the target was never reached, or nothing was played', () => {
    expect(findGoalCompletion('spm', 1290, 1400, played(...times(30, 1399)))).toBeNull();
    expect(findGoalCompletion('spm', 1290, 1400, [])).toBeNull();
  });

  it('does not depend on the order of the input', () => {
    const matches = played(1000, 1000, ...times(10, 1400), 500).reverse();
    expect(findGoalCompletion('spm', 1290, 1400, matches)?.match.match.match_id).toBe(11);
  });

  it('works for deaths, where lower is better', () => {
    const matches = makeCountedMatches(10, { player_deaths: 3, match_duration_s: 1800 });
    expect(findGoalCompletion('deaths_per_10', 1.5, 1, matches)?.value).toBeCloseTo(1, 6);
    expect(findGoalCompletion('deaths_per_10', 1.5, 0.99, matches)).toBeNull();
  });
});

describe('compareToStart', () => {
  it.each([
    ['spm', 1290, 1350, 'better'],
    ['spm', 1290, 1262, 'worse'],
    ['spm', 1290, 1290, 'same'],
    ['deaths_per_10', 1.5, 1.2, 'better'],
    ['deaths_per_10', 1.5, 1.8, 'worse'],
    ['deaths_per_10', 1.5, 1.5, 'same'],
  ] as const)('%s from %d to %d is %s', (metric, baseline, current, expected) => {
    expect(compareToStart(metric, baseline, current)).toBe(expected);
  });
});

describe('hitting the target exactly', () => {
  /** Ten matches. The totals matter: they come to exactly the target. */
  const matchesOf = (seconds: number[], total: number, field: 'net_worth' | 'player_deaths') =>
    seconds.map((match_duration_s, i) => {
      const each = Math.floor(total / seconds.length);
      const value = i === 0 ? total - each * (seconds.length - 1) : each;
      return makeCountedMatch({ match_duration_s, [field]: value }, i);
    });

  // 64 deaths in 20,000 seconds is exactly 1.92 per 10 minutes.
  const deathSeconds = [2067, 1292, 1596, 1723, 2602, 2077, 2054, 2637, 1812, 2140];
  // 440,370 souls in 18,873 seconds is exactly 1,400 per minute.
  const soulSeconds = [1200, 2092, 1514, 1561, 2363, 1691, 2107, 2379, 2460, 1506];

  it.each([
    ['deaths_per_10', 3, 1.92, matchesOf(deathSeconds, 64, 'player_deaths')],
    ['spm', 1290, 1400, matchesOf(soulSeconds, 440_370, 'net_worth')],
  ] as const)('meets a %s goal', (metric, baseline, target, matches) => {
    const result = computeGoalProgress(metric, baseline, target, matches);
    expect(result).toMatchObject({ status: 'complete', currentValue: target, progressPercent: 100 });
    expect(findGoalCompletion(metric, baseline, target, matches)?.value).toBe(target);
  });

  it.each([
    // One second less makes the deaths average 1.9201; one soul less makes 1,399.997.
    ['deaths_per_10', 3, 1.92, matchesOf([2066, ...deathSeconds.slice(1)], 64, 'player_deaths')],
    ['spm', 1290, 1400, matchesOf(soulSeconds, 440_369, 'net_worth')],
  ] as const)('does not meet a %s goal that is just short', (metric, baseline, target, matches) => {
    expect(computeGoalProgress(metric, baseline, target, matches).status).toBe('in_progress');
    expect(findGoalCompletion(metric, baseline, target, matches)).toBeNull();
  });

  it('works for every deaths target from 0.03 to 5, whatever the match lengths', () => {
    for (let hundredths = 3; hundredths <= 500; hundredths++) {
      // 60,000 seconds is 100 blocks of 10 minutes, so this many deaths is exactly the target.
      const seconds = Array.from({ length: 10 }, (_, i) => 5500 + ((hundredths * (i + 1) * 37) % 901));
      seconds[9]! += 60_000 - seconds.reduce((sum, s) => sum + s, 0);
      const matches = matchesOf(seconds, hundredths, 'player_deaths');
      const target = Number((hundredths / 100).toFixed(2));
      expect(computeGoalProgress('deaths_per_10', 9, target, matches).status).toBe('complete');
    }
  });
});

describe('the first real goal: 1,290.4 to 1,400 souls per minute', () => {
  it('is about 54% done at an average of 1,350', () => {
    const matches = makeCountedMatches(6, { net_worth: 1350 * 30, match_duration_s: 1800 });
    const result = computeGoalProgress('spm', 1290.4, 1400, matches);
    if (result.status === 'not_enough_matches') throw new Error('expected progress');
    expect(result.progressPercent).toBeCloseTo(54.38, 2);
  });
});

// ─── splitAtGoalCreation ──────────────────────────────────────────────────

describe('splitAtGoalCreation', () => {
  // Goal created 100 seconds after the base timestamp.
  const goalCreatedAt = new Date((BASE_S + 100) * 1000);

  function matchAt(start_time_s: number, hero_id?: number): CountedMatch {
    return {
      counted: true,
      match: {
        match_id: start_time_s,
        match_duration_s: 1800,
        abandoned_time_s: null,
        player_match_outcome: 1,
        game_mode: 1,

        match_mode: 1,
        net_worth: 42_000,
        player_deaths: 7,
        start_time_s,
        hero_id,
      },
    };
  }

  // ── boundary ──────────────────────────────────────────────────────────

  it('puts a match started 1 second before goal creation in before', () => {
    const { before, after } = splitAtGoalCreation([matchAt(BASE_S + 99)], goalCreatedAt);
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(0);
  });

  it('puts a match started at exactly goal creation time in before', () => {
    // This match was in progress when the goal was set — it started earlier, belongs in before.
    const { before, after } = splitAtGoalCreation([matchAt(BASE_S + 100)], goalCreatedAt);
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(0);
  });

  it('puts a match started 1 second after goal creation in after', () => {
    const { before, after } = splitAtGoalCreation([matchAt(BASE_S + 101)], goalCreatedAt);
    expect(before).toHaveLength(0);
    expect(after).toHaveLength(1);
  });

  it('splits a mixed list at the right boundary', () => {
    const matches = [
      matchAt(BASE_S + 50),  // before
      matchAt(BASE_S + 100), // before — exactly at threshold
      matchAt(BASE_S + 150), // after
    ];
    const { before, after } = splitAtGoalCreation(matches, goalCreatedAt);
    expect(before).toHaveLength(2);
    expect(after).toHaveLength(1);
  });

  // ── hero filter ───────────────────────────────────────────────────────

  it('includes all heroes when heroId is not set', () => {
    const matches = [matchAt(BASE_S + 50, 10), matchAt(BASE_S + 50, 20), matchAt(BASE_S + 50)];
    const { before } = splitAtGoalCreation(matches, goalCreatedAt);
    expect(before).toHaveLength(3);
  });

  it('filters to only the specified hero in both groups', () => {
    const matches = [
      matchAt(BASE_S + 50, 10),  // before, hero 10 ✓
      matchAt(BASE_S + 50, 20),  // before, wrong hero
      matchAt(BASE_S + 150, 10), // after, hero 10 ✓
      matchAt(BASE_S + 150, 20), // after, wrong hero
    ];
    const { before, after } = splitAtGoalCreation(matches, goalCreatedAt, 10);
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(1);
    expect(before[0]?.match.hero_id).toBe(10);
    expect(after[0]?.match.hero_id).toBe(10);
  });

  it('excludes matches with no hero_id when heroId is set', () => {
    const { before } = splitAtGoalCreation([matchAt(BASE_S + 50)], goalCreatedAt, 10);
    expect(before).toHaveLength(0);
  });

  // ── validation ────────────────────────────────────────────────────────

  it('throws when goalCreatedAt is not a valid Date', () => {
    expect(() =>
      splitAtGoalCreation([], new Date('not-a-date')),
    ).toThrow(/not a valid Date/);
  });

  it('throws when a match has a NaN start_time_s', () => {
    expect(() =>
      splitAtGoalCreation([matchAt(NaN)], goalCreatedAt),
    ).toThrow(/start_time_s/);
  });

  it('throws when a match has a negative start_time_s', () => {
    expect(() =>
      splitAtGoalCreation([matchAt(-1)], goalCreatedAt),
    ).toThrow(/start_time_s/);
  });
});
