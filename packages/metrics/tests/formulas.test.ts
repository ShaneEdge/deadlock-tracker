import { describe, it, expect } from 'vitest';
import { calcSpm, calcDeathsPer10, pooledSpm, pooledDeathsPer10 } from '../src/formulas.js';

describe('calcSpm', () => {
  it('42,000 souls in a 35-minute match is 1,200 SPM (spec example)', () => {
    expect(calcSpm(42_000, 35 * 60)).toBe(1200);
  });

  it('throws when duration is zero', () => {
    expect(() => calcSpm(42_000, 0)).toThrow();
  });

  it('throws when duration is negative', () => {
    expect(() => calcSpm(42_000, -1)).toThrow();
  });
});

describe('calcDeathsPer10', () => {
  it('7 deaths in a 35-minute match is 2.0 deaths per 10 minutes (spec example)', () => {
    expect(calcDeathsPer10(7, 35 * 60)).toBe(2.0);
  });

  it('throws when duration is zero', () => {
    expect(() => calcDeathsPer10(7, 0)).toThrow();
  });
});

describe('pooledSpm', () => {
  it('divides total souls by total minutes, not by averaging each rate (spec example)', () => {
    // Match A: 30,000 souls / 25 min = 1,200 SPM
    // Match B: 60,000 souls / 40 min = 1,500 SPM
    // Wrong (average of rates): (1,200 + 1,500) / 2 = 1,350
    // Correct (pooled): 90,000 / 65 = 1,384.6…
    const result = pooledSpm([
      { netWorth: 30_000, durationSeconds: 25 * 60 },
      { netWorth: 60_000, durationSeconds: 40 * 60 },
    ]);
    expect(result).toBeCloseTo(90_000 / 65, 5);
    expect(result).not.toBeCloseTo(1350, 1); // ensure it is NOT the naive average
  });

  it('throws when given no matches', () => {
    expect(() => pooledSpm([])).toThrow();
  });
});

describe('pooledDeathsPer10', () => {
  it('divides total deaths by total 10-minute units across matches', () => {
    // Match A: 3 deaths / 20 min → 1.5 d/10
    // Match B: 9 deaths / 30 min → 3.0 d/10
    // Pooled: 12 deaths / 5 ten-minute units = 2.4 d/10
    const result = pooledDeathsPer10([
      { deaths: 3, durationSeconds: 20 * 60 },
      { deaths: 9, durationSeconds: 30 * 60 },
    ]);
    expect(result).toBeCloseTo(2.4, 5);
  });

  it('throws when given no matches', () => {
    expect(() => pooledDeathsPer10([])).toThrow();
  });
});
