import type { Match, Metric, Outcome, RecentAverages, WinRate, WinRates } from './api.js';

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

/** Local date without the time. Adds the year only when it is not this year. */
export function formatDay(
  iso: string,
  { now = new Date(), locale, timeZone }: DateSettings = {},
): string {
  const date = new Date(iso);
  const year = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone });
  const isThisYear = year.format(date) === year.format(now);
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    ...(!isThisYear && { year: 'numeric' }),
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

export function winLossText({ wins, losses }: WinRate): string {
  return `(${plural(wins, 'win', 'wins')}, ${plural(losses, 'loss', 'losses')})`;
}

export function noWinRateText(mode: string, { noResult }: WinRate): string {
  return noResult === 0
    ? `No ${mode} matches yet`
    : `No ${mode} wins or losses recorded yet`;
}

export function noResultText({ standard, ranked }: WinRates): string {
  const counts = `${plural(standard.noResult, 'standard match', 'standard matches')} and ${plural(ranked.noResult, 'ranked match', 'ranked matches')}`;
  return `${counts} had no win or loss recorded, so they are left out.`;
}

/** Rounds minutes up, so nobody is told to come back too early. */
export function formatWait(seconds: number): string {
  if (seconds < 60) return plural(seconds, 'second', 'seconds');
  return plural(Math.ceil(seconds / 60), 'minute', 'minutes');
}

export function plural(count: number, one: string, many: string): string {
  return `${formatWhole(count)} ${count === 1 ? one : many}`;
}

export const METRIC_NAMES: Record<Metric, string> = {
  SPM: 'souls per minute',
  DEATHS_PER_10: 'deaths per 10 minutes',
};

const GOAL_DECIMALS: Record<Metric, number> = { SPM: 0, DEATHS_PER_10: 2 };

/** Goals show deaths with 2 decimals, because small steps matter when comparing to a target. */
export function formatGoalValue(metric: Metric, value: number, locale?: string): string {
  const digits = GOAL_DECIMALS[metric];
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

/** Rounds down, so 99.7% never looks finished. */
export function formatPercent(percent: number): string {
  return `${Math.floor(percent)}%`;
}

/** Compares what the player sees, so a target that looks equal to the average is refused. */
export function isBetterTarget(metric: Metric, target: number, average: number): boolean {
  const shown = Number(average.toFixed(GOAL_DECIMALS[metric]));
  return metric === 'SPM' ? target > shown : target < shown;
}

/** Reads what was typed, such as "1,400" or "1,25". Null when it is not a usable target. */
export function parseTarget(metric: Metric, text: string): number | null {
  if (metric === 'SPM') {
    const typed = text.trim();
    if (!/^(\d+|\d{1,3}([,. ]\d{3})+)$/.test(typed)) return null;
    const value = Number(typed.replace(/\D/g, ''));
    return value >= 1 && value <= 10_000 ? value : null;
  }
  const typed = text.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(typed)) return null;
  const value = Number(typed);
  return value <= 100 ? value : null;
}
