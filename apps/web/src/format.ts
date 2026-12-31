import type { Match, Outcome, RecentAverages } from './api.js';

// All rounding happens here. `undefined` as the language means "whatever the browser uses".
const NO_VALUE = '–';

export function formatWhole(value: number | null, locale?: string): string {
  if (value === null) return NO_VALUE;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
}

export function formatOneDecimal(value: number | null, locale?: string): string {
  if (value === null) return NO_VALUE;
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value);
}

export function formatLength(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export interface DateSettings {
  now?: Date;
  locale?: string;
  timeZone?: string;
}

/** Local date and time. Adds the year only when it is not this year. */
export function formatDate(
  iso: string,
  { now = new Date(), locale, timeZone }: DateSettings = {},
): string {
  const date = new Date(iso);
  // Compare years in the same time zone, or matches around New Year come out wrong.
  const year = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone });
  const isThisYear = year.format(date) === year.format(now);
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    ...(!isThisYear && { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(date);
}

/** Dates are shown without seconds, so "after 12:05" could be too early. This gives 12:06. */
export function roundUpToMinute(iso: string): string {
  return new Date(Math.ceil(Date.parse(iso) / 60_000) * 60_000).toISOString();
}

const STREET_BRAWL = 4;

export function modeName(match: Pick<Match, 'mode' | 'gameMode'>): string {
  if (match.mode === 'STANDARD') return 'Standard';
  if (match.mode === 'RANKED') return 'Ranked';
  return match.gameMode === STREET_BRAWL ? 'Street Brawl' : 'Other';
}

/** The symbol backs up the color; the word carries the meaning. */
export const OUTCOMES: Record<Outcome, { symbol: string; label: string }> = {
  WIN: { symbol: '▲', label: 'Win' },
  LOSS: { symbol: '▼', label: 'Loss' },
  PENALIZED: { symbol: '!', label: 'Penalized' },
  PENALIZED_PARTY: { symbol: '!', label: 'Party penalized' },
  NOT_SCORED: { symbol: '–', label: 'Not scored' },
  UNKNOWN: { symbol: '?', label: 'Not recorded' },
};

const REASONS: Record<string, string> = {
  short_match: 'Shorter than 10 minutes',
  abandoned: 'This player left early',
  invalid_outcome: 'No win or loss was recorded',
};

export function exclusionReasons(match: Pick<Match, 'exclusionReasons' | 'gameMode'>): string[] {
  const text = match.exclusionReasons.map((reason) => {
    if (reason === 'invalid_game_mode' || reason === 'invalid_match_mode') {
      return match.gameMode === STREET_BRAWL
        ? 'Street Brawl, not standard or ranked'
        : 'Not a standard or ranked match';
    }
    return REASONS[reason] ?? 'Another reason';
  });
  return [...new Set(text)]; // both mode checks can fail, but say it once
}

export function averagesTitle({ matchesUsed }: RecentAverages): string {
  if (matchesUsed >= 10) return 'Last 10 counted matches';
  return `Based on ${plural(matchesUsed, 'counted match', 'counted matches')} (fewer than 10 available)`;
}

/** Rounds minutes up, so nobody is told to come back too early. */
export function formatWait(seconds: number): string {
  if (seconds < 60) return plural(seconds, 'second', 'seconds');
  return plural(Math.ceil(seconds / 60), 'minute', 'minutes');
}

export function plural(count: number, one: string, many: string): string {
  return `${formatWhole(count)} ${count === 1 ? one : many}`;
}
