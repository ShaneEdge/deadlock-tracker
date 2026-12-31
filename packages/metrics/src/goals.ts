import { pooledSpm, pooledDeathsPer10 } from './formulas.js';
import type { CountedMatch } from './filtering.js';

export type Metric = 'spm' | 'deaths_per_10';

export const MIN_NEW_MATCHES = 4;  // owner confirmed: > 3 is a sufficient sample
export const MIN_BASELINE_MATCHES = 5;
export const BASELINE_WINDOW = 20; // up to 20 counted matches before goal creation
export const CURRENT_WINDOW = 10;  // latest 10 counted matches after goal creation

/** Returns a new array sorted oldest-first by start_time_s. Never mutates the input. */
function sortedByStartTime(matches: ReadonlyArray<CountedMatch>): CountedMatch[] {
  return [...matches].sort((a, b) => a.match.start_time_s - b.match.start_time_s);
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

/** True when the current value is at the target or better. */
export function reachesTarget(metric: Metric, currentValue: number, target: number): boolean {
  return higherIsBetter(metric) ? currentValue >= target : currentValue <= target;
}

/** Progress stops at 0%, which hides getting worse. This says it directly. */
export function compareToStart(
  metric: Metric,
  baseline: number,
  currentValue: number,
): 'better' | 'same' | 'worse' {
  if (currentValue === baseline) return 'same';
  return currentValue > baseline === higherIsBetter(metric) ? 'better' : 'worse';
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
 * Sorts by start_time_s internally — input order does not matter.
 * Throws when fewer than 5 counted matches are available (spec requirement).
 *
 * The baseline is calculated once when the goal is created and stored.
 * It is never recalculated as new matches are played.
 */
export function computeBaseline(
  metric: Metric,
  countedMatchesBeforeGoal: ReadonlyArray<CountedMatch>,
): number {
  const sorted = sortedByStartTime(countedMatchesBeforeGoal);
  const window = sorted.slice(-BASELINE_WINDOW);
  if (window.length < MIN_BASELINE_MATCHES) {
    throw new Error(
      `Baseline requires at least ${MIN_BASELINE_MATCHES} counted matches, got ${window.length}`,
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
 * Sorts by start_time_s internally — input order does not matter.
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
 * only matches started after the goal was created (use splitAtGoalCreation).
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

  const isComplete = matchesPlayed >= CURRENT_WINDOW && reachesTarget(metric, currentValue, target);

  return {
    status: isComplete ? 'complete' : 'in_progress',
    baseline,
    currentValue,
    target,
    progressPercent,
    matchesPlayed,
  };
}

export interface GoalCompletion {
  /** The match that completed the goal. */
  match: CountedMatch;
  /** The average over the 10 matches ending with that one. */
  value: number;
}

/**
 * Finds the first time the goal was met, or null if it never was.
 *
 * computeGoalProgress only looks at the latest 10 matches. A player could reach the target and
 * slip back before anyone opens the page, so this goes through every run of 10 in order.
 */
export function findGoalCompletion(
  metric: Metric,
  baseline: number,
  target: number,
  countedMatchesAfterGoal: ReadonlyArray<CountedMatch>,
): GoalCompletion | null {
  const sorted = sortedByStartTime(countedMatchesAfterGoal);
  for (let end = CURRENT_WINDOW; end <= sorted.length; end++) {
    const run = sorted.slice(end - CURRENT_WINDOW, end);
    const result = computeGoalProgress(metric, baseline, target, run);
    const match = run.at(-1);
    if (result.status === 'complete' && match) return { match, value: result.currentValue };
  }
  return null;
}

/**
 * Splits all counted matches into two groups relative to when a goal was created.
 *
 * A match belongs in `before` when start_time_s <= the goal creation second.
 * This correctly handles matches that were in progress when the goal was set:
 * they started earlier, so their start_time_s is less than the goal creation time.
 *
 * When heroId is supplied only that hero's matches appear in either group.
 *
 * Throws if goalCreatedAt is not a valid Date, or if any match has an invalid
 * start_time_s (NaN, Infinity, or negative). The unit is Unix epoch seconds.
 */
export function splitAtGoalCreation(
  countedMatches: ReadonlyArray<CountedMatch>,
  goalCreatedAt: Date,
  heroId?: number,
): { before: CountedMatch[]; after: CountedMatch[] } {
  if (!Number.isFinite(goalCreatedAt.getTime())) {
    throw new Error(`goalCreatedAt is not a valid Date: ${goalCreatedAt}`);
  }

  // Floor to seconds to match start_time_s. A match starting in the same second
  // as the goal creation is treated as "before" (was already in progress).
  const thresholdS = Math.floor(goalCreatedAt.getTime() / 1000);

  const before: CountedMatch[] = [];
  const after: CountedMatch[] = [];

  for (const m of countedMatches) {
    if (!Number.isFinite(m.match.start_time_s) || m.match.start_time_s < 0) {
      throw new Error(
        `Match ${m.match.match_id} has an invalid start_time_s: ${m.match.start_time_s}. ` +
        'Expected Unix epoch seconds.',
      );
    }

    if (heroId !== undefined && m.match.hero_id !== heroId) continue;

    if (m.match.start_time_s <= thresholdS) {
      before.push(m);
    } else {
      after.push(m);
    }
  }

  return { before, after };
}
