import { describe, it, expect } from 'vitest';
import { classifyMatch, classifyMatches } from '../src/filtering.js';
import type { RawMatch, FilterConfig } from '../src/filtering.js';

// Placeholder config — actual numeric values confirmed in milestone 2.
// Both standard and ranked mode values belong in validGameModes (or validMatchModes,
// depending on which field the API uses — to be confirmed).
const CONFIG: FilterConfig = {
  validGameModes: new Set([2, 4]),
  validMatchModes: null, // skip match_mode check until values are confirmed
};

const baseMatch: RawMatch = {
  match_id: '1',
  match_duration_s: 1800,
  abandoned_time_s: null,
  player_match_outcome: 1,
  game_mode: 2,
  net_worth: 42_000,
  player_deaths: 7,
  start_time_s: 1_704_067_200, // 2024-01-01T00:00:00Z
};

describe('classifyMatch — game_mode and basic rules', () => {
  it('counts a match that meets all rules', () => {
    expect(classifyMatch(baseMatch, CONFIG).counted).toBe(true);
  });

  it('excludes a match shorter than 600 seconds', () => {
    const result = classifyMatch({ ...baseMatch, match_duration_s: 599 }, CONFIG);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('short_match');
  });

  it('counts a match of exactly 600 seconds (spec says "under 600" to exclude)', () => {
    expect(classifyMatch({ ...baseMatch, match_duration_s: 600 }, CONFIG).counted).toBe(true);
  });

  it('excludes an abandoned match', () => {
    const result = classifyMatch({ ...baseMatch, abandoned_time_s: 300 }, CONFIG);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('abandoned');
  });

  it('excludes a match with an outcome other than 1 or 2', () => {
    const result = classifyMatch({ ...baseMatch, player_match_outcome: 3 }, CONFIG);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('invalid_outcome');
  });

  it('counts a loss (outcome = 2)', () => {
    expect(classifyMatch({ ...baseMatch, player_match_outcome: 2 }, CONFIG).counted).toBe(true);
  });

  it('excludes a match with an unrecognised game_mode', () => {
    const result = classifyMatch({ ...baseMatch, game_mode: 99 }, CONFIG);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('invalid_game_mode');
  });

  it('counts a match in the second valid game_mode', () => {
    expect(classifyMatch({ ...baseMatch, game_mode: 4 }, CONFIG).counted).toBe(true);
  });

  it('reports all failing reasons when multiple rules are broken', () => {
    const result = classifyMatch(
      { ...baseMatch, match_duration_s: 400, abandoned_time_s: 200 },
      CONFIG,
    );
    expect(result.counted).toBe(false);
    if (!result.counted) {
      expect(result.reasons).toContain('short_match');
      expect(result.reasons).toContain('abandoned');
    }
  });
});

describe('classifyMatch — match_mode field', () => {
  const configWithMatchModes: FilterConfig = {
    validGameModes: new Set([2]),
    validMatchModes: new Set([10, 11]),
  };

  it('counts a match whose match_mode is in the valid set', () => {
    const result = classifyMatch({ ...baseMatch, match_mode: 10 }, configWithMatchModes);
    expect(result.counted).toBe(true);
  });

  it('excludes a match whose match_mode is not in the valid set', () => {
    const result = classifyMatch({ ...baseMatch, match_mode: 99 }, configWithMatchModes);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('invalid_match_mode');
  });

  it('excludes a match with no match_mode when validMatchModes is set', () => {
    // match_mode is undefined but we have a required set — treat as invalid
    const result = classifyMatch({ ...baseMatch }, configWithMatchModes);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('invalid_match_mode');
  });

  it('ignores match_mode entirely when validMatchModes is null', () => {
    // Even a weird match_mode value should not cause exclusion
    const result = classifyMatch({ ...baseMatch, match_mode: 99 }, CONFIG);
    expect(result.counted).toBe(true);
  });
});

describe('FilterConfig validation', () => {
  it('throws when validGameModes is empty', () => {
    expect(() =>
      classifyMatch(baseMatch, { validGameModes: new Set(), validMatchModes: null }),
    ).toThrow(/validGameModes is empty/);
  });

  it('throws when validMatchModes is an empty Set (null skips the check; empty Set is a mistake)', () => {
    expect(() =>
      classifyMatch(baseMatch, { validGameModes: new Set([2]), validMatchModes: new Set() }),
    ).toThrow(/validMatchModes is an empty Set/);
  });

  it('does not throw when validMatchModes is null', () => {
    expect(() =>
      classifyMatch(baseMatch, { validGameModes: new Set([2]), validMatchModes: null }),
    ).not.toThrow();
  });
});

describe('classifyMatches', () => {
  it('classifies a mixed list correctly', () => {
    const results = classifyMatches(
      [baseMatch, { ...baseMatch, match_id: '2', match_duration_s: 400 }],
      CONFIG,
    );
    expect(results[0]?.counted).toBe(true);
    expect(results[1]?.counted).toBe(false);
  });
});
