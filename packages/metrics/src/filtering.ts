export type ExclusionReason =
  | 'short_match'       // match_duration_s < 600
  | 'abandoned'         // abandoned_time_s is not null
  | 'invalid_outcome'   // player_match_outcome is not 1 (win) or 2 (loss)
  | 'invalid_game_mode'; // game_mode is not in the caller-supplied valid set

export interface RawMatch {
  match_id: string | number;
  match_duration_s: number;
  abandoned_time_s: number | null;
  player_match_outcome: number;
  game_mode: number;
  net_worth: number;
  player_deaths: number;
  started_at: string;
  hero_id?: number;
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
 * Valid game modes are passed in by the caller because the actual numeric values
 * are not yet confirmed — they will be supplied by the API layer in milestone 2.
 * Both standard and ranked modes should be included in the set.
 */
export function classifyMatch(
  match: RawMatch,
  validGameModes: ReadonlySet<number>,
): ClassifiedMatch {
  const reasons: ExclusionReason[] = [];

  if (match.match_duration_s < 600) reasons.push('short_match');
  if (match.abandoned_time_s !== null) reasons.push('abandoned');
  if (match.player_match_outcome !== 1 && match.player_match_outcome !== 2)
    reasons.push('invalid_outcome');
  if (!validGameModes.has(match.game_mode)) reasons.push('invalid_game_mode');

  if (reasons.length === 0) return { match, counted: true };
  return { match, counted: false, reasons };
}

export function classifyMatches(
  matches: ReadonlyArray<RawMatch>,
  validGameModes: ReadonlySet<number>,
): ClassifiedMatch[] {
  return matches.map((m) => classifyMatch(m, validGameModes));
}
