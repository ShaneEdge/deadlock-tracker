import {
  BASELINE_WINDOW,
  classifyMatches,
  compareToStart,
  computeBaseline,
  computeGoalProgress,
  CONFIRMED_FILTER_CONFIG,
  CURRENT_WINDOW,
  findGoalCompletion,
  MIN_BASELINE_MATCHES,
  MIN_NEW_MATCHES,
  reachesTarget,
  splitAtGoalCreation,
  validateGoalTarget,
} from '@deadlock-tracker/metrics';
import type { CountedMatch, Metric } from '@deadlock-tracker/metrics';
import type { GoalStore, SavedGoal } from './db/goalStore.js';
import type { SavedHistory } from './db/store.js';
import type { ApiMatch } from './deadlock/schema.js';

export type GoalErrorCode =
  | 'BAD_USER_INPUT'
  | 'COOKIE_NOT_KEPT'
  | 'NOT_ENOUGH_MATCHES'
  | 'TARGET_NOT_BETTER'
  | 'START_CHANGED'
  | 'GOAL_ALREADY_SET'
  | 'GOAL_NOT_FOUND';

/** The message is safe to show to users. */
export class GoalError extends Error {
  constructor(
    readonly code: GoalErrorCode,
    message: string,
    readonly details: Record<string, number> = {},
  ) {
    super(message);
    this.name = 'GoalError';
  }
}

export interface GoalInput {
  metric: Metric;
  heroId?: number | null;
  target: number;
  /** The starting average the player was shown. */
  expectedBaseline: number;
}

export interface GoalRequest extends GoalInput {
  accountId: number;
  heroId: number | null;
}

export interface GoalStartOption {
  heroId: number | null;
  countedMatches: number;
  matchesUsed: number;
  spm: number | null;
  deathsPer10: number | null;
  firstMatchAt: string | null;
  lastMatchAt: string | null;
}

export interface GoalStart {
  matchesNeeded: number;
  suggestedHeroId: number | null;
  options: GoalStartOption[];
}

export interface GoalView {
  id: string;
  metric: Metric;
  heroId: number | null;
  target: number;
  baseline: number;
  createdAt: string;
  status: 'active' | 'met';
  newMatches: number | null;
  matchesNeeded: number;
  matchesToMeet: number;
  current: number | null;
  progressPercent: number | null;
  comparedToStart: 'better' | 'same' | 'worse' | null;
  atTarget: boolean;
  metAt: string | null;
}

/**
 * Setting, checking and ending goals. `ownerId` is null when the browser sent no usable cookie.
 * Matches come from `getHistory`, which keeps to the rule for contacting the Deadlock API.
 */
export function createGoals(
  store: GoalStore,
  getHistory: (accountId: number) => Promise<Pick<SavedHistory, 'matches'>>,
) {
  /** This owner's goal with its progress. Saves it as met the first time that is seen. */
  async function get(ownerId: string | null, accountId: number): Promise<GoalView | null> {
    const goal = ownerId === null ? null : await store.load(ownerId, accountId);
    if (goal === null) return null;
    if (goal.status === 'met') return metView(goal, goal.metAt, goal.metValue);

    const matches = countedMatches((await getHistory(accountId)).matches);
    const { after } = splitAtGoalCreation(matches, goal.createdAt, goal.heroId ?? undefined);
    const completion = findGoalCompletion(goal.metric, goal.baseline, goal.target, after);
    if (completion === null) return activeView(goal, after);

    const metAt = startOf(completion.match);
    await store.markMet(goal.ownerId, goal.id, metAt, completion.value);
    return metView(goal, metAt, completion.value);
  }

  return {
    get,

    async getStart(accountId: number): Promise<GoalStart> {
      const { matches } = await getHistory(accountId);
      const { before } = splitAtGoalCreation(countedMatches(matches), await store.now());
      const byHero = groupByHero(before);
      const heroes = [...byHero].sort((a, b) => b[1].length - a[1].length);
      return {
        matchesNeeded: MIN_BASELINE_MATCHES,
        suggestedHeroId: suggestHero(before, byHero),
        options: [toStartOption(null, before), ...heroes.map((hero) => toStartOption(...hero))],
      };
    },

    async set(ownerId: string | null, request: GoalRequest): Promise<GoalView> {
      const { accountId, metric, heroId, target, expectedBaseline } = request;
      checkTarget(metric, target);
      // Without the cookie this browser could never see or end the goal, so do not save one.
      if (ownerId === null) {
        throw new GoalError('COOKIE_NOT_KEPT', 'This browser did not keep the cookie. Nothing was saved.');
      }

      const { matches } = await getHistory(accountId);
      // The old goal may have just been met, which makes room for a new one.
      const existing = await get(ownerId, accountId);
      if (existing?.status === 'active') throw alreadySet();

      const createdAt = await store.now();
      const { before } = splitAtGoalCreation(countedMatches(matches), createdAt, heroId ?? undefined);
      if (before.length < MIN_BASELINE_MATCHES) {
        throw new GoalError(
          'NOT_ENOUGH_MATCHES',
          `A goal needs ${MIN_BASELINE_MATCHES} counted matches, and there are ${before.length}.`,
        );
      }
      const baseline = computeBaseline(metric, before);
      // Ignores differences far too small to see. This only decides whether to ask again; the
      // target is always compared exactly.
      if (Math.abs(baseline - expectedBaseline) > 1e-6) {
        throw new GoalError('START_CHANGED', 'The starting average has changed. Nothing was saved.', {
          baseline,
        });
      }
      try {
        validateGoalTarget(metric, baseline, target);
      } catch {
        throw new GoalError('TARGET_NOT_BETTER', 'The target must be better than the starting average.');
      }

      const baselineMatches = Math.min(before.length, BASELINE_WINDOW);
      const goal = await store.create({
        ownerId, accountId, heroId, metric, target, baseline, baselineMatches, createdAt,
      });
      if (goal === null) throw alreadySet();
      return activeView(goal, []);
    },

    /** Null once ended. A goal that turns out to be met is given back instead. */
    async end(ownerId: string | null, accountId: number, goalId: string): Promise<GoalView | null> {
      const goal = await get(ownerId, accountId);
      // The same answer for "never existed" and "belongs to someone else".
      if (ownerId === null || goal?.id !== goalId) {
        throw new GoalError('GOAL_NOT_FOUND', 'This browser has no such goal.');
      }
      if (goal.status === 'met') return goal;
      await store.end(ownerId, goalId);
      return null;
    },
  };
}

export type Goals = ReturnType<typeof createGoals>;

function alreadySet() {
  return new GoalError('GOAL_ALREADY_SET', 'There is already an active goal for this player.');
}

function checkTarget(metric: Metric, target: number): void {
  if (metric === 'spm') {
    if (Number.isInteger(target) && target >= 1 && target <= 10_000) return;
    throw new GoalError('BAD_USER_INPUT', 'target must be a whole number from 1 to 10000');
  }
  if (target >= 0 && target <= 100 && Number(target.toFixed(2)) === target) return;
  throw new GoalError('BAD_USER_INPUT', 'target must be from 0 to 100, with up to 2 decimals');
}

function countedMatches(matches: ReadonlyArray<ApiMatch>): CountedMatch[] {
  const raw = matches.map((match) => ({ ...match, start_time_s: match.start_time }));
  return classifyMatches(raw, CONFIRMED_FILTER_CONFIG).filter((match) => match.counted);
}

function startOf({ match }: CountedMatch): Date {
  return new Date(match.start_time_s * 1000);
}

function newest(matches: ReadonlyArray<CountedMatch>, count: number): CountedMatch[] {
  return [...matches].sort((a, b) => b.match.start_time_s - a.match.start_time_s).slice(0, count);
}

function groupByHero(matches: ReadonlyArray<CountedMatch>): Map<number, CountedMatch[]> {
  const groups = new Map<number, CountedMatch[]>();
  for (const match of matches) {
    const heroId = match.match.hero_id;
    if (heroId === undefined) continue;
    groups.set(heroId, [...(groups.get(heroId) ?? []), match]);
  }
  return groups;
}

function toStartOption(heroId: number | null, matches: CountedMatch[]): GoalStartOption {
  const used = newest(matches, BASELINE_WINDOW);
  const [last, first] = [used[0], used.at(-1)];
  const enough = matches.length >= MIN_BASELINE_MATCHES;
  return {
    heroId,
    countedMatches: matches.length,
    matchesUsed: used.length,
    spm: enough ? computeBaseline('spm', matches) : null,
    deathsPer10: enough ? computeBaseline('deaths_per_10', matches) : null,
    firstMatchAt: enough && first ? startOf(first).toISOString() : null,
    lastMatchAt: enough && last ? startOf(last).toISOString() : null,
  };
}

function suggestHero(
  matches: CountedMatch[],
  byHero: Map<number, CountedMatch[]>,
): number | null {
  const recent = groupByHero(newest(matches, BASELINE_WINDOW));
  const [favourite] = [...recent]
    .filter(([heroId]) => (byHero.get(heroId)?.length ?? 0) >= MIN_BASELINE_MATCHES)
    .sort((a, b) => b[1].length - a[1].length);
  return favourite?.[0] ?? null;
}

function sharedView(goal: SavedGoal) {
  return {
    id: goal.id,
    metric: goal.metric,
    heroId: goal.heroId,
    target: goal.target,
    baseline: goal.baseline,
    createdAt: goal.createdAt.toISOString(),
    matchesNeeded: MIN_NEW_MATCHES,
    matchesToMeet: CURRENT_WINDOW,
  };
}

function activeView(goal: SavedGoal, after: CountedMatch[]): GoalView {
  const { metric, baseline, target } = goal;
  const progress = computeGoalProgress(metric, baseline, target, after);
  const current = progress.status === 'not_enough_matches' ? null : progress.currentValue;
  return {
    ...sharedView(goal),
    status: 'active',
    newMatches: progress.matchesPlayed,
    current,
    progressPercent: progress.status === 'not_enough_matches' ? null : progress.progressPercent,
    comparedToStart: current === null ? null : compareToStart(metric, baseline, current),
    atTarget: current !== null && reachesTarget(metric, current, target),
    metAt: null,
  };
}

function metView(goal: SavedGoal, metAt: Date | null, metValue: number | null): GoalView {
  return {
    ...sharedView(goal),
    status: 'met',
    newMatches: null,
    current: metValue,
    progressPercent: 100,
    comparedToStart: 'better',
    atTarget: true,
    metAt: metAt?.toISOString() ?? null,
  };
}
