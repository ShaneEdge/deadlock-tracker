import { classifyMatch, CONFIRMED_FILTER_CONFIG, toMode } from './filtering.js';
import type { RawMatch } from './filtering.js';
import { SMALL_SAMPLE_BELOW } from './winRates.js';

/** The stretch this measures: 20:00 to 30:00. */
const START_S = 1200;
const END_S = 1800;
const TEAM_SIZE = 6;
const MIN_GAP_PERCENT = 10;

/** One player's souls over time, in the shape the Deadlock API sends. The two lists line up. */
export interface MidGamePlayer {
  account_id: number;
  team: string;
  stats_time_stamp_s: ReadonlyArray<number>;
  stats_net_worth: ReadonlyArray<number>;
}

/** Souls earned in the stretch. The enemy total covers all six enemies. */
export interface MidGameSouls {
  own: number;
  enemyTotal: number;
}

export interface MidGameResult extends MidGameSouls {
  match: RawMatch;
}

export interface MidGameGroup {
  wins: number;
  matches: number;
  /** From 0 to 100, not rounded. Null when there are no matches. */
  winPercent: number | null;
  /** This group's share of the mode's matches, from 0 to 100, not rounded. Null when there are none. */
  sharePercent: number | null;
}

/** Whether wins were less or more common when the player fell behind. */
export type MidGameConclusion =
  | 'NO_MATCHES'
  | 'TOO_FEW'
  | 'WINS_LESS_COMMON'
  | 'NO_CLEAR_DIFFERENCE'
  | 'WINS_MORE_COMMON';

export interface MidGameMode {
  keptUp: MidGameGroup;
  fellBehind: MidGameGroup;
  conclusion: MidGameConclusion;
}

/** A counted match that lasted the whole stretch. */
export function reachedMidGameEnd(match: RawMatch): boolean {
  return match.match_duration_s >= END_S && classifyMatch(match, CONFIRMED_FILTER_CONFIG).counted;
}

/** Null when the match can't be measured, for example when the player is not in it. */
export function measureMidGame(
  players: ReadonlyArray<MidGamePlayer>,
  accountId: number,
): MidGameSouls | null {
  const player = players.find((other) => other.account_id === accountId);
  if (!player || players.length !== TEAM_SIZE * 2) return null;
  const enemies = players.filter((other) => other.team !== player.team);
  if (enemies.length !== TEAM_SIZE || new Set(enemies.map((enemy) => enemy.team)).size !== 1) {
    return null;
  }

  const own = soulsEarned(player);
  if (own === null) return null;
  let enemyTotal = 0;
  for (const enemy of enemies) {
    const earned = soulsEarned(enemy);
    if (earned === null) return null;
    enemyTotal += earned;
  }
  return enemyTotal > 0 ? { own, enemyTotal } : null;
}

function soulsEarned(player: MidGamePlayer): number | null {
  const at = (time: number) => player.stats_net_worth[player.stats_time_stamp_s.indexOf(time)];
  const [start, end] = [at(START_S), at(END_S)];
  return start === undefined || end === undefined ? null : end - start;
}

/**
 * More than 10% below the average enemy. Exactly 10% below is not behind. This is
 * `own < 0.9 * enemyTotal / 6`, in whole numbers so that rounding can't move a match.
 */
export function fellBehind({ own, enemyTotal }: MidGameSouls): boolean {
  return own * TEAM_SIZE * 10 < enemyTotal * 9;
}

/** Standard and ranked are never added together. */
export function summarizeMidGame(results: ReadonlyArray<MidGameResult>): {
  standard: MidGameMode;
  ranked: MidGameMode;
} {
  const summaryFor = (mode: 'STANDARD' | 'RANKED') =>
    toMidGameMode(
      results.filter(({ match }) => toMode(match.game_mode, match.match_mode) === mode),
    );
  return { standard: summaryFor('STANDARD'), ranked: summaryFor('RANKED') };
}

function toMidGameMode(results: ReadonlyArray<MidGameResult>): MidGameMode {
  const toGroup = (group: ReadonlyArray<MidGameResult>): MidGameGroup => {
    const wins = group.filter(({ match }) => match.player_match_outcome === 1).length;
    return {
      wins,
      matches: group.length,
      winPercent: group.length === 0 ? null : (wins * 100) / group.length,
      sharePercent: results.length === 0 ? null : (group.length * 100) / results.length,
    };
  };
  const keptUp = toGroup(results.filter((result) => !fellBehind(result)));
  const behind = toGroup(results.filter(fellBehind));
  return { keptUp, fellBehind: behind, conclusion: conclude(keptUp, behind) };
}

/**
 * Only names a difference when it is at least 10 points and its 95% likely range leaves out
 * zero. It says what went together, never what caused it.
 */
function conclude(keptUp: MidGameGroup, behind: MidGameGroup): MidGameConclusion {
  if (keptUp.matches + behind.matches === 0) return 'NO_MATCHES';
  if (Math.min(keptUp.matches, behind.matches) < SMALL_SAMPLE_BELOW) return 'TOO_FEW';

  // Whole numbers again, so a gap of exactly 10 points counts.
  const product = keptUp.matches * behind.matches;
  const gap = keptUp.wins * behind.matches - behind.wins * keptUp.matches;
  if (Math.abs(gap) * 100 < MIN_GAP_PERCENT * product) return 'NO_CLEAR_DIFFERENCE';
  const [low, high] = likelyDifference(keptUp, behind);
  if (low > 0) return 'WINS_LESS_COMMON';
  if (high < 0) return 'WINS_MORE_COMMON';
  return 'NO_CLEAR_DIFFERENCE';
}

/** 95% likely range for a's win rate minus b's (Newcombe's method, from two Wilson ranges). */
function likelyDifference(a: MidGameGroup, b: MidGameGroup): [low: number, high: number] {
  const [rateA, rateB] = [a.wins / a.matches, b.wins / b.matches];
  const [lowA, highA] = likelyRate(a);
  const [lowB, highB] = likelyRate(b);
  const difference = rateA - rateB;
  return [
    difference - Math.hypot(rateA - lowA, highB - rateB),
    difference + Math.hypot(highA - rateA, rateB - lowB),
  ];
}

function likelyRate({ wins, matches }: MidGameGroup): [low: number, high: number] {
  const z = 1.959964;
  const rate = wins / matches;
  const scale = 1 + z ** 2 / matches;
  const middle = (rate + z ** 2 / (2 * matches)) / scale;
  const spread =
    (z * Math.sqrt((rate * (1 - rate)) / matches + z ** 2 / (4 * matches ** 2))) / scale;
  return [middle - spread, middle + spread];
}
