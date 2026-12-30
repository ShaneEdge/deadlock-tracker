export type ExclusionReason =
  | 'short_match'        // match_duration_s < 600
  | 'abandoned'          // abandoned_time_s is not null
  | 'invalid_outcome'    // player_match_outcome is not 1 (win) or 2 (loss)
  | 'invalid_game_mode'  // game_mode is not in FilterConfig.validGameModes
  | 'invalid_match_mode'; // match_mode is not in FilterConfig.validMatchModes (when provided)

export interface RawMatch {
  match_id: string | number;
  match_duration_s: number;
  abandoned_time_s: number | null;
  player_match_outcome: number;
  /** Mode field present on all API match objects. Confirm valid values in milestone 2. */
  game_mode: number;
  /**
   * Second mode field present alongside game_mode in the API response.
   * The standard/ranked distinction may live here rather than in game_mode.
   * Confirm which field and values to use before milestone 2.
   */
  match_mode?: number;
  net_worth: number;
  player_deaths: number;
  /**
   * Match start time as Unix epoch seconds (the API field `start_time` is an integer).
   * Confirm the unit is seconds (not milliseconds) in milestone 2.
   */
  start_time_s: number;
  hero_id?: number;
}

export interface FilterConfig {
  /**
   * Valid game_mode values. Both standard and ranked mode values belong here.
   * Pass a non-empty set once confirmed in milestone 2.
   */
  validGameModes: ReadonlySet<number>;
  /**
   * Valid match_mode values, or null to skip the check.
   * Set to null until values are confirmed in milestone 2 — the standard/ranked
   * distinction may turn out to live in this field instead of game_mode.
   */
  validMatchModes: ReadonlySet<number> | null;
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
 * Pass a FilterConfig with the valid mode values. Use validMatchModes: null until
 * milestone 2 confirms which field carries the standard/ranked distinction.
 */
export function classifyMatch(match: RawMatch, config: FilterConfig): ClassifiedMatch {
  if (config.validGameModes.size === 0) {
    throw new Error(
      'FilterConfig.validGameModes is empty — populate it with the confirmed game_mode values before filtering',
    );
  }
  if (config.validMatchModes !== null && config.validMatchModes.size === 0) {
    throw new Error(
      'FilterConfig.validMatchModes is an empty Set — either add confirmed values or pass null to skip the check',
    );
  }

  const reasons: ExclusionReason[] = [];

  if (match.match_duration_s < 600) reasons.push('short_match');
  if (match.abandoned_time_s !== null) reasons.push('abandoned');
  if (match.player_match_outcome !== 1 && match.player_match_outcome !== 2)
    reasons.push('invalid_outcome');
  if (!config.validGameModes.has(match.game_mode)) reasons.push('invalid_game_mode');
  if (config.validMatchModes !== null) {
    if (match.match_mode === undefined || !config.validMatchModes.has(match.match_mode))
      reasons.push('invalid_match_mode');
  }

  if (reasons.length === 0) return { match, counted: true };
  return { match, counted: false, reasons };
}

export function classifyMatches(
  matches: ReadonlyArray<RawMatch>,
  config: FilterConfig,
): ClassifiedMatch[] {
  return matches.map((m) => classifyMatch(m, config));
}
