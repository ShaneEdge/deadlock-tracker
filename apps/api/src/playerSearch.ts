import { avatarPath } from './avatars.js';
import { fetchPlayer, searchPlayersByName } from './deadlock/client.js';
import type { ClientOptions } from './deadlock/client.js';
import { MAX_ACCOUNT_ID } from './deadlock/schema.js';
import type { ApiPlayer } from './deadlock/schema.js';

const MAX_QUERY_LENGTH = 200;
/** A SteamID64 is this number plus the account ID. */
const STEAM_ID64_BASE = 76_561_197_960_265_728n;
const STEAM_LINK = /^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(\w+)\/([^/?#]+)/i;

/** The message is safe to show to users. */
export class SearchInputError extends Error {}

export interface PlayerView {
  accountId: string;
  name: string;
  avatarUrl: string | null;
  matchesLast30Days: number | null;
}

export interface PlayerSearchView {
  /** The account ID that was typed, if any, even when it has no profile. */
  accountId: string | null;
  players: PlayerView[];
  idLookupFailed: boolean;
  nameLookupFailed: boolean;
}

export interface ParsedSearch {
  accountId: number | null;
  name: string | null;
}

/** Works out what was typed. A short number could be an ID or a name, so it gives both. */
export function parseSearch(input: string): ParsedSearch {
  const text = input.trim();
  if (text === '') throw new SearchInputError('Type a Steam name, account ID or profile link.');
  if (text.length > MAX_QUERY_LENGTH) {
    throw new SearchInputError(`That search is too long. Use ${MAX_QUERY_LENGTH} characters or fewer.`);
  }

  const link = STEAM_LINK.exec(text);
  if (link) {
    const accountId = link[1]?.toLowerCase() === 'profiles' ? fromSteamId64(link[2] ?? '') : null;
    if (accountId === null) {
      throw new SearchInputError(
        'Only steamcommunity.com/profiles/ links with a 17-digit number work here. Custom /id/ links cannot be looked up.',
      );
    }
    return { accountId, name: null };
  }

  if (/^\d{17}$/.test(text)) {
    const accountId = fromSteamId64(text);
    if (accountId === null) throw new SearchInputError('That 17-digit number is not a player SteamID.');
    return { accountId, name: null };
  }

  const isAccountId = /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= MAX_ACCOUNT_ID;
  return { accountId: isAccountId ? Number(text) : null, name: text };
}

function fromSteamId64(text: string): number | null {
  if (!/^\d{17}$/.test(text)) return null;
  // BigInt, because these are too large for a normal number to hold exactly.
  const accountId = BigInt(text) - STEAM_ID64_BASE;
  return accountId >= 1n && accountId <= BigInt(MAX_ACCOUNT_ID) ? Number(accountId) : null;
}

/**
 * A short number needs two lookups. If one fails, this shows what the other found and says
 * which failed. It only throws when there is nothing to show.
 */
export async function findPlayers(
  input: string,
  options: ClientOptions,
): Promise<PlayerSearchView> {
  const { accountId, name } = parseSearch(input);
  const [byId, byName] = await Promise.allSettled([
    accountId === null ? null : fetchPlayer(accountId, options),
    name === null ? [] : searchPlayersByName(name, options),
  ]);
  const idMatch = byId.status === 'fulfilled' ? byId.value : null;
  const nameMatches = byName.status === 'fulfilled' ? byName.value : [];

  // An exact ID goes first. The Map keeps one entry per player.
  const players = new Map<number, ApiPlayer>();
  for (const player of idMatch ? [idMatch, ...nameMatches] : nameMatches) {
    if (!players.has(player.account_id)) players.set(player.account_id, player);
  }
  if (players.size === 0) {
    if (byId.status === 'rejected') throw byId.reason;
    if (byName.status === 'rejected') throw byName.reason;
  }
  return {
    accountId: accountId === null ? null : String(accountId),
    players: [...players.values()].map(toPlayerView),
    idLookupFailed: byId.status === 'rejected',
    nameLookupFailed: byName.status === 'rejected',
  };
}

export function toPlayerView(player: ApiPlayer): PlayerView {
  return {
    accountId: String(player.account_id),
    name: player.personaname,
    avatarUrl: avatarPath(player.avatarmedium),
    matchesLast30Days: player.matches_played_last_30d,
  };
}
