export type ExclusionReason =
  | 'short_match'        // match_duration_s < 600
  | 'abandoned'          // this player abandoned (abandoned_time_s > 0)
  | 'invalid_outcome'    // player_match_outcome is not 1 (win) or 2 (loss)
  | 'invalid_game_mode'  // game_mode is not in FilterConfig.validGameModes
  | 'invalid_match_mode'; // match_mode is not in FilterConfig.validMatchModes

export interface RawMatch {
  match_id: string | number;
  match_duration_s: number;
  /**
   * Seconds into the match when THIS player abandoned. 0 or null means they did not.
   * Another player abandoning does not set it.
   */
  abandoned_time_s: number | null;
  player_match_outcome: number;
  /** The rule set: 1 = normal, 4 = Street Brawl. */
  game_mode: number;
  /** The queue: 1 = unranked ("standard"), 4 = ranked. Street Brawl is also 1. */
  match_mode: number;
  net_worth: number;
  player_deaths: number;
  /** Match start time in Unix epoch seconds (the API calls this field `start_time`). */
  start_time_s: number;
  hero_id?: number;
}

export interface FilterConfig {
  /** Accepted game_mode values. Must not be empty. */
  validGameModes: ReadonlySet<number>;
  /** Accepted match_mode values. Must not be empty. */
  validMatchModes: ReadonlySet<number>;
}

/**
 * Standard and ranked matches, confirmed against the live API on 2026-12-30:
 * standard is game_mode 1 + match_mode 1; ranked is game_mode 1 + match_mode 4.
 * Both fields are needed: Street Brawl (game_mode 4) also uses match_mode 1.
 */
export const CONFIRMED_FILTER_CONFIG: FilterConfig = {
  validGameModes: new Set([1]),
  validMatchModes: new Set([1, 4]),
};

export type Mode = 'STANDARD' | 'RANKED' | 'OTHER';

/** Needs both fields: Street Brawl shares match_mode 1 with standard. */
export function toMode(gameMode: number, matchMode: number): Mode {
  if (gameMode !== 1) return 'OTHER';
  if (matchMode === 1) return 'STANDARD';
  if (matchMode === 4) return 'RANKED';
  return 'OTHER';
}

export interface CountedMatch {
  match: RawMatch;
  counted: true;
}

export interface ExcludedMatch {
  match: RawMatch;
  counted: false;
  reasons: ExclusionReason[];
}

export type ClassifiedMatch = CountedMatch | ExcludedMatch;

/**
 * Decide whether one match counts toward averages and goals.
 *
 * Use CONFIRMED_FILTER_CONFIG for real data. A match can have several exclusion reasons.
 */
export function classifyMatch(match: RawMatch, config: FilterConfig): ClassifiedMatch {
  if (config.validGameModes.size === 0) {
    throw new Error(
      'FilterConfig.validGameModes is empty — use CONFIRMED_FILTER_CONFIG or add accepted values',
    );
  }
  if (config.validMatchModes.size === 0) {
    throw new Error(
      'FilterConfig.validMatchModes is empty — use CONFIRMED_FILTER_CONFIG or add accepted values',
    );
  }

  const reasons: ExclusionReason[] = [];

  if (match.match_duration_s < 600) reasons.push('short_match');
  if (match.abandoned_time_s !== null && match.abandoned_time_s > 0) reasons.push('abandoned');
  if (match.player_match_outcome !== 1 && match.player_match_outcome !== 2)
    reasons.push('invalid_outcome');
  if (!config.validGameModes.has(match.game_mode)) reasons.push('invalid_game_mode');
  if (!config.validMatchModes.has(match.match_mode)) reasons.push('invalid_match_mode');

  if (reasons.length === 0) return { match, counted: true };
  return { match, counted: false, reasons };
}

export function classifyMatches(
  matches: ReadonlyArray<RawMatch>,
  config: FilterConfig,
): ClassifiedMatch[] {
  return matches.map((m) => classifyMatch(m, config));
}
