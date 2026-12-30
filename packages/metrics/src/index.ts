export { calcSpm, calcDeathsPer10, pooledSpm, pooledDeathsPer10 } from './formulas';
export type {
  RawMatch,
  ClassifiedMatch,
  CountedMatch,
  ExcludedMatch,
  ExclusionReason,
} from './filtering';
export { classifyMatch, classifyMatches } from './filtering';
export type { Metric, GoalProgressResult } from './goals';
export { computeBaseline, computeGoalProgress, validateGoalTarget } from './goals';
