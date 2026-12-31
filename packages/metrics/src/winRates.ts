import { toMode } from './filtering.js';
import type { RawMatch } from './filtering.js';

/** With fewer results than this, a win rate says little. */
export const SMALL_SAMPLE_BELOW = 20;

export interface WinRate {
  wins: number;
  losses: number;
  /** Matches in this mode without a recorded win or loss. */
  noResult: number;
  /** From 0 to 100, not rounded. Null when there are no wins or losses. */
  winPercent: number | null;
  /** True for 1 to 19 results. */
  smallSample: boolean;
}

export interface WinRates {
  standard: WinRate;
  ranked: WinRate;
}

type ResultFields = Pick<RawMatch, 'game_mode' | 'match_mode' | 'player_match_outcome'>;

/**
 * Win rates over every match given. Unlike averages, short and abandoned matches are used too,
 * as long as they have a win or loss, so this does not use classifyMatch.
 */
export function computeWinRates(matches: ReadonlyArray<ResultFields>): WinRates {
  const rateFor = (mode: 'STANDARD' | 'RANKED') =>
    toWinRate(matches.filter((match) => toMode(match.game_mode, match.match_mode) === mode));
  return { standard: rateFor('STANDARD'), ranked: rateFor('RANKED') };
}

function toWinRate(matches: ReadonlyArray<ResultFields>): WinRate {
  const wins = matches.filter((match) => match.player_match_outcome === 1).length;
  const losses = matches.filter((match) => match.player_match_outcome === 2).length;
  const results = wins + losses;
  return {
    wins,
    losses,
    noResult: matches.length - results,
    winPercent: results === 0 ? null : (wins * 100) / results,
    smallSample: results > 0 && results < SMALL_SAMPLE_BELOW,
  };
}
