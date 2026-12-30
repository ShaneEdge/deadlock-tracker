import { describe, it, expect } from 'vitest';
import { classifyMatch, classifyMatches } from '../src/filtering';
import type { RawMatch } from '../src/filtering';

// Placeholder set — actual numeric values confirmed in milestone 2.
// Both standard and ranked modes belong here once we know the numbers.
const VALID_MODES = new Set([2, 4]);

const baseMatch: RawMatch = {
  match_id: '1',
  match_duration_s: 1800,
  abandoned_time_s: null,
  player_match_outcome: 1,
  game_mode: 2,
  net_worth: 42_000,
  player_deaths: 7,
  started_at: '2024-01-01T00:00:00Z',
};

describe('classifyMatch', () => {
  it('counts a match that meets all rules', () => {
    expect(classifyMatch(baseMatch, VALID_MODES).counted).toBe(true);
  });

  it('excludes a match shorter than 600 seconds', () => {
    const result = classifyMatch({ ...baseMatch, match_duration_s: 599 }, VALID_MODES);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('short_match');
  });

  it('counts a match of exactly 600 seconds (spec says "under 600" to exclude)', () => {
    expect(classifyMatch({ ...baseMatch, match_duration_s: 600 }, VALID_MODES).counted).toBe(true);
  });

  it('excludes an abandoned match', () => {
    const result = classifyMatch({ ...baseMatch, abandoned_time_s: 300 }, VALID_MODES);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('abandoned');
  });

  it('excludes a match with an outcome other than 1 or 2', () => {
    const result = classifyMatch({ ...baseMatch, player_match_outcome: 3 }, VALID_MODES);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('invalid_outcome');
  });

  it('counts a loss (outcome = 2)', () => {
    expect(
      classifyMatch({ ...baseMatch, player_match_outcome: 2 }, VALID_MODES).counted,
    ).toBe(true);
  });

  it('excludes a match with an unrecognised game mode', () => {
    const result = classifyMatch({ ...baseMatch, game_mode: 99 }, VALID_MODES);
    expect(result.counted).toBe(false);
    if (!result.counted) expect(result.reasons).toContain('invalid_game_mode');
  });

  it('counts a match in the second valid game mode', () => {
    expect(classifyMatch({ ...baseMatch, game_mode: 4 }, VALID_MODES).counted).toBe(true);
  });

  it('reports all failing reasons when multiple rules are broken', () => {
    const result = classifyMatch(
      { ...baseMatch, match_duration_s: 400, abandoned_time_s: 200 },
      VALID_MODES,
    );
    expect(result.counted).toBe(false);
    if (!result.counted) {
      expect(result.reasons).toContain('short_match');
      expect(result.reasons).toContain('abandoned');
    }
  });
});

describe('classifyMatches', () => {
  it('classifies a mixed list correctly', () => {
    const results = classifyMatches(
      [baseMatch, { ...baseMatch, match_id: '2', match_duration_s: 400 }],
      VALID_MODES,
    );
    expect(results[0]?.counted).toBe(true);
    expect(results[1]?.counted).toBe(false);
  });
});
