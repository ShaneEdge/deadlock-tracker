import {
  calcDeathsPer10,
  calcSpm,
  classifyMatch,
  CONFIRMED_FILTER_CONFIG,
  pooledDeathsPer10,
  pooledSpm,
} from '@deadlock-tracker/metrics';
import type { ExclusionReason } from '@deadlock-tracker/metrics';
import type { ApiMatch } from './deadlock/schema.js';

export type Mode = 'STANDARD' | 'RANKED' | 'OTHER';

/** Names from Valve's EPlayerMatchOutcome. */
const OUTCOMES = {
  1: 'WIN',
  2: 'LOSS',
  3: 'PENALIZED',
  4: 'PENALIZED_PARTY',
  5: 'NOT_SCORED',
} as const;

export type Outcome = (typeof OUTCOMES)[keyof typeof OUTCOMES] | 'UNKNOWN';

export interface MatchView {
  id: string;
  heroId: number;
  startedAt: string;
  durationSeconds: number;
  netWorth: number;
  deaths: number;
  gameMode: number;
  matchMode: number;
  mode: Mode;
  outcome: Outcome;
  spm: number | null;
  deathsPer10: number | null;
  counted: boolean;
  exclusionReasons: ExclusionReason[];
}

export function toMode(gameMode: number, matchMode: number): Mode {
  if (gameMode !== 1) return 'OTHER';
  if (matchMode === 1) return 'STANDARD';
  if (matchMode === 4) return 'RANKED';
  return 'OTHER';
}

/** 0 (Valve's "invalid") and any number we do not recognise become UNKNOWN. */
export function toOutcome(value: number): Outcome {
  return (OUTCOMES as Record<number, Outcome>)[value] ?? 'UNKNOWN';
}

function toMatchView(match: ApiMatch): MatchView {
  const classified = classifyMatch({ ...match, start_time_s: match.start_time }, CONFIRMED_FILTER_CONFIG);
  const duration = match.match_duration_s;
  return {
    id: String(match.match_id),
    heroId: match.hero_id,
    startedAt: new Date(match.start_time * 1000).toISOString(),
    durationSeconds: duration,
    netWorth: match.net_worth,
    deaths: match.player_deaths,
    gameMode: match.game_mode,
    matchMode: match.match_mode,
    mode: toMode(match.game_mode, match.match_mode),
    outcome: toOutcome(match.player_match_outcome),
    // A rate over zero minutes has no meaning, so show nothing rather than fail.
    spm: duration > 0 ? calcSpm(match.net_worth, duration) : null,
    deathsPer10: duration > 0 ? calcDeathsPer10(match.player_deaths, duration) : null,
    counted: classified.counted,
    exclusionReasons: classified.counted ? [] : classified.reasons,
  };
}

/** Newest first, whatever order the API used. */
export function toMatchViews(matches: ReadonlyArray<ApiMatch>): MatchView[] {
  return [...matches].sort((a, b) => b.start_time - a.start_time).map(toMatchView);
}

const RECENT_MATCHES = 10;

export interface RecentAverages {
  matchesUsed: number;
  spm: number | null;
  deathsPer10: number | null;
}

/**
 * Pooled stats over the newest counted matches. Expects the full history, newest first.
 * Pooling divides total souls by total minutes, so it is not the average of the rows.
 */
export function toRecentAverages(newestFirst: ReadonlyArray<MatchView>): RecentAverages {
  const recent = newestFirst.filter((match) => match.counted).slice(0, RECENT_MATCHES);
  if (recent.length === 0) return { matchesUsed: 0, spm: null, deathsPer10: null };
  return {
    matchesUsed: recent.length,
    spm: pooledSpm(recent),
    deathsPer10: pooledDeathsPer10(recent),
  };
}
