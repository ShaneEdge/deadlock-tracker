import { pooledSpm, pooledDeathsPer10 } from './formulas.js';
import type { CountedMatch } from './filtering.js';

export type Metric = 'spm' | 'deaths_per_10';

const MIN_NEW_MATCHES = 4;  // owner confirmed: > 3 is a sufficient sample
const BASELINE_WINDOW = 20; // up to 20 counted matches before goal creation
const CURRENT_WINDOW = 10;  // latest 10 counted matches after goal creation

/** Returns a new array sorted oldest-first by started_at. Never mutates the input. */
function sortedByStartTime(matches: ReadonlyArray<CountedMatch>): CountedMatch[] {
  return [...matches].sort((a, b) =>
    a.match.started_at.localeCompare(b.match.started_at),
  );
}

function pooled(metric: Metric, matches: ReadonlyArray<CountedMatch>): number {
  if (metric === 'spm') {
    return pooledSpm(
      matches.map((m) => ({ netWorth: m.match.net_worth, durationSeconds: m.match.match_duration_s })),
    );
  }
  return pooledDeathsPer10(
    matches.map((m) => ({ deaths: m.match.player_deaths, durationSeconds: m.match.match_duration_s })),
  );
}

function higherIsBetter(metric: Metric): boolean {
  return metric === 'spm';
}

/** Throws if the target is not strictly better than the baseline for the given metric. */
export function validateGoalTarget(metric: Metric, baseline: number, target: number): void {
  const ok = higherIsBetter(metric) ? target > baseline : target < baseline;
  if (!ok) {
    const direction = higherIsBetter(metric) ? 'higher' : 'lower';
    throw new Error(
      `Target (${target}) must be ${direction} than baseline (${baseline}) for metric "${metric}"`,
    );
  }
}

/**
 * Returns the baseline: pooled average of up to the 20 most recent counted matches.
 * Sorts by started_at internally — input order does not matter.
 * Throws when fewer than 5 counted matches are available (spec requirement).
 */
export function computeBaseline(
  metric: Metric,
  countedMatchesBeforeGoal: ReadonlyArray<CountedMatch>,
): number {
  const sorted = sortedByStartTime(countedMatchesBeforeGoal);
  const window = sorted.slice(-BASELINE_WINDOW);
  if (window.length < 5) {
    throw new Error(
      `Baseline requires at least 5 counted matches, got ${window.length}`,
    );
  }
  return pooled(metric, window);
}

export type GoalProgressResult =
  | { status: 'not_enough_matches'; matchesPlayed: number; needed: number }
  | {
      status: 'in_progress' | 'complete';
      baseline: number;
      currentValue: number;
      target: number;
      progressPercent: number;
      matchesPlayed: number;
    };

/**
 * Computes how far the player has moved from baseline toward target.
 * Sorts by started_at internally — input order does not matter.
 *
 * Formula: (current − baseline) / (target − baseline), clamped to 0–100%.
 *
 * This works for both metrics even though deaths is "lower is better":
 * when current improves (drops), both numerator and denominator are negative,
 * so the result is a positive percentage. E.g. baseline=3.0, target=2.0, current=2.5:
 *   (2.5 − 3.0) / (2.0 − 3.0) = −0.5 / −1.0 = 50%
 *
 * The goal is complete only once 10 new matches have been played AND the
 * current value has reached the target. The caller is responsible for passing
 * only matches started after the goal was created.
 */
export function computeGoalProgress(
  metric: Metric,
  baseline: number,
  target: number,
  countedMatchesAfterGoal: ReadonlyArray<CountedMatch>,
): GoalProgressResult {
  const matchesPlayed = countedMatchesAfterGoal.length;

  if (matchesPlayed < MIN_NEW_MATCHES) {
    return { status: 'not_enough_matches', matchesPlayed, needed: MIN_NEW_MATCHES };
  }

  const sorted = sortedByStartTime(countedMatchesAfterGoal);
  const window = sorted.slice(-CURRENT_WINDOW);
  const currentValue = pooled(metric, window);

  const rawProgress = (currentValue - baseline) / (target - baseline);
  const progressPercent = Math.min(1, Math.max(0, rawProgress)) * 100;

  const isAtTarget = higherIsBetter(metric) ? currentValue >= target : currentValue <= target;
  const isComplete = matchesPlayed >= CURRENT_WINDOW && isAtTarget;

  return {
    status: isComplete ? 'complete' : 'in_progress',
    baseline,
    currentValue,
    target,
    progressPercent,
    matchesPlayed,
  };
}
