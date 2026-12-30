import { z } from 'zod';

/**
 * GraphQL Int is a signed 32-bit number. A larger value would fail the whole query,
 * so reject it here, where only that one match is skipped.
 */
const graphqlInt = z.int32();
const count = graphqlInt.nonnegative();

/**
 * Bounds that only make sense in seconds (2020 to 2100). If the API ever switched
 * to milliseconds, every value would land far above the maximum and be rejected.
 */
const MIN_START_TIME_S = Date.UTC(2020, 0, 1) / 1000;
const MAX_START_TIME_S = Date.UTC(2100, 0, 1) / 1000;

/**
 * One match as the Deadlock API sends it. Lists only the fields we use; extra fields
 * are ignored so that API additions do not break us. Mode and outcome accept
 * unfamiliar numbers: an unfamiliar value is a match we exclude, not bad data.
 */
export const apiMatchSchema = z.object({
  match_id: z.number().int().nonnegative(), // returned as an ID, so not limited to 32 bits
  hero_id: count,
  start_time: z.number().int().min(MIN_START_TIME_S).max(MAX_START_TIME_S),
  match_duration_s: count,
  net_worth: count,
  player_deaths: count,
  player_match_outcome: z.number().int(),
  game_mode: graphqlInt,
  match_mode: graphqlInt,
  // The API marks this one field as optional; treat missing the same as null.
  abandoned_time_s: count.nullish().transform((v) => v ?? null),
});

export type ApiMatch = z.infer<typeof apiMatchSchema>;
