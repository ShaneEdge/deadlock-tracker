/**
 * Souls per minute based on final net worth.
 * UI should label this "based on final net worth" — it may differ from total souls collected.
 */
export function calcSpm(netWorth: number, durationSeconds: number): number {
  if (durationSeconds <= 0) throw new Error(`Duration must be positive, got ${durationSeconds}`);
  return netWorth / (durationSeconds / 60);
}

/**
 * Deaths per 10 minutes. Shown per-10 so "2.0" reads better than "0.2".
 */
export function calcDeathsPer10(deaths: number, durationSeconds: number): number {
  if (durationSeconds <= 0) throw new Error(`Duration must be positive, got ${durationSeconds}`);
  return deaths / (durationSeconds / 600);
}

/**
 * Pooled SPM across multiple matches: total souls / total minutes.
 * Never average each match's SPM — that lets short matches punch above their weight.
 */
export function pooledSpm(
  matches: ReadonlyArray<{ netWorth: number; durationSeconds: number }>,
): number {
  if (matches.length === 0) throw new Error('No matches provided');
  const totalSouls = matches.reduce((sum, m) => sum + m.netWorth, 0);
  const totalMinutes = matches.reduce((sum, m) => sum + m.durationSeconds / 60, 0);
  return totalSouls / totalMinutes;
}

/**
 * Pooled deaths per 10 minutes: total deaths / total 10-minute units.
 */
export function pooledDeathsPer10(
  matches: ReadonlyArray<{ deaths: number; durationSeconds: number }>,
): number {
  if (matches.length === 0) throw new Error('No matches provided');
  const totalDeaths = matches.reduce((sum, m) => sum + m.deaths, 0);
  const totalUnits = matches.reduce((sum, m) => sum + m.durationSeconds / 600, 0);
  return totalDeaths / totalUnits;
}
