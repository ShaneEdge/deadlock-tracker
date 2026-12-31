import { describe, expect, it } from 'vitest';
import {
  averagesTitle,
  exclusionReasons,
  formatDate,
  formatLength,
  formatOneDecimal,
  formatWhole,
  modeName,
} from '../src/format.js';

describe('numbers', () => {
  it('rounds for display', () => {
    expect(formatWhole(1200, 'en-US')).toBe('1,200');
    expect(formatWhole(1384.6, 'en-US')).toBe('1,385');
    expect(formatOneDecimal(2, 'en-US')).toBe('2.0');
    expect(formatOneDecimal(2.25, 'de-DE')).toBe('2,3');
  });

  it('shows a dash when there is no value', () => {
    expect(formatWhole(null)).toBe('–');
    expect(formatOneDecimal(null)).toBe('–');
  });

  it('shows length as minutes and seconds', () => {
    expect(formatLength(2100)).toBe('35:00');
    expect(formatLength(3909)).toBe('65:09');
    expect(formatLength(0)).toBe('0:00');
  });
});

describe('dates', () => {
  // Intl can put special narrow spaces before AM and PM.
  const show = (iso: string, now: string, timeZone: string, locale = 'en-US') =>
    formatDate(iso, { now: new Date(now), timeZone, locale }).replace(/\s/g, ' ');

  it('uses the local day in each time zone', () => {
    const args = ['2026-06-10T02:30:00Z', '2026-06-20T00:00:00Z'] as const;
    expect(show(...args, 'America/New_York')).toBe('Jun 9, 10:30 PM');
    expect(show(...args, 'Asia/Tokyo')).toBe('Jun 10, 11:30 AM');
  });

  it("follows the browser's language", () => {
    const text = show('2026-06-10T14:30:00Z', '2026-06-20T00:00:00Z', 'UTC', 'en-GB');
    expect(text).toBe('10 Jun, 14:30');
  });

  it('shows the year only for other years', () => {
    expect(show('2025-06-10T14:30:00Z', '2026-06-20T00:00:00Z', 'UTC')).toBe('Jun 10, 2025, 2:30 PM');
    expect(show('2026-01-01T00:00:00Z', '2026-06-20T00:00:00Z', 'UTC')).not.toContain('2026');
  });

  it('decides which year it is in local time', () => {
    // 03:00 UTC on 1 January is still 31 December in New York.
    const newYear = '2027-01-01T03:00:00Z';
    expect(show(newYear, '2027-01-02T12:00:00Z', 'UTC')).toBe('Jan 1, 3:00 AM');
    expect(show(newYear, '2027-01-02T12:00:00Z', 'America/New_York')).toBe('Dec 31, 2026, 10:00 PM');
    expect(show(newYear, '2027-01-01T04:00:00Z', 'America/New_York')).toBe('Dec 31, 10:00 PM');
  });
});

describe('wording', () => {
  it('names each mode in full', () => {
    expect(modeName({ mode: 'STANDARD', gameMode: 1 })).toBe('Standard');
    expect(modeName({ mode: 'RANKED', gameMode: 1 })).toBe('Ranked');
    expect(modeName({ mode: 'OTHER', gameMode: 4 })).toBe('Street Brawl');
    expect(modeName({ mode: 'OTHER', gameMode: 9 })).toBe('Other');
  });

  it('gives every reason in words, and one mode reason when both checks fail', () => {
    expect(
      exclusionReasons({
        gameMode: 9,
        exclusionReasons: ['short_match', 'abandoned', 'invalid_outcome', 'invalid_game_mode', 'invalid_match_mode'],
      }),
    ).toEqual([
      'Shorter than 10 minutes',
      'This player left early',
      'No win or loss was recorded',
      'Not a standard or ranked match',
    ]);
    expect(exclusionReasons({ gameMode: 4, exclusionReasons: ['invalid_game_mode'] })).toEqual([
      'Street Brawl, not standard or ranked',
    ]);
  });

  it.each([
    [10, 'Last 10 counted matches'],
    [6, 'Based on 6 counted matches (fewer than 10 available)'],
    [1, 'Based on 1 counted match (fewer than 10 available)'],
  ])('titles the average of %i matches', (matchesUsed, title) => {
    expect(averagesTitle({ matchesUsed, spm: 1, deathsPer10: 1 })).toBe(title);
  });
});
