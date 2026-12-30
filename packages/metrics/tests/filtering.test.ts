import { describe, it, expect } from 'vitest';
import { classifyMatch, classifyMatches, CONFIRMED_FILTER_CONFIG } from '../src/filtering.js';
import type { RawMatch } from '../src/filtering.js';

const CONFIG = CONFIRMED_FILTER_CONFIG;

const baseMatch: RawMatch = {
  match_id: '1',
  match_duration_s: 1800,
  abandoned_time_s: 0,
  player_match_outcome: 1,
  game_mode: 1,
  match_mode: 1,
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

  it('counts a match when abandoned_time_s is 0 (what the API sends for "did not abandon")', () => {
    expect(classifyMatch({ ...baseMatch, abandoned_time_s: 0 }, CONFIG).counted).toBe(true);
  });

  it('counts a match when abandoned_time_s is null', () => {
    expect(classifyMatch({ ...baseMatch, abandoned_time_s: null }, CONFIG).counted).toBe(true);
  });

  it.each([1, 967])('excludes a match when abandoned_time_s is above 0 (%i)', (seconds) => {
    expect(classifyMatch({ ...baseMatch, abandoned_time_s: seconds }, CONFIG)).toMatchObject({
      counted: false,
      reasons: ['abandoned'],
    });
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

describe('classifyMatch — confirmed mode values', () => {
  it.each([
    ['standard', 1, 1],
    ['ranked', 1, 4],
  ])('counts %s (game_mode %i, match_mode %i)', (_name, game_mode, match_mode) => {
    expect(classifyMatch({ ...baseMatch, game_mode, match_mode }, CONFIG).counted).toBe(true);
  });

  it.each([
    ['Street Brawl', 4, 1, 'invalid_game_mode'],
    ['a private lobby', 1, 2, 'invalid_match_mode'],
  ])('excludes %s (game_mode %i, match_mode %i)', (_name, game_mode, match_mode, reason) => {
    expect(classifyMatch({ ...baseMatch, game_mode, match_mode }, CONFIG)).toMatchObject({
      counted: false,
      reasons: [reason],
    });
  });
});

describe('FilterConfig validation', () => {
  it('throws when validGameModes is empty', () => {
    expect(() =>
      classifyMatch(baseMatch, { ...CONFIG, validGameModes: new Set() }),
    ).toThrow(/validGameModes is empty/);
  });

  it('throws when validMatchModes is empty', () => {
    expect(() =>
      classifyMatch(baseMatch, { ...CONFIG, validMatchModes: new Set() }),
    ).toThrow(/validMatchModes is empty/);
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
