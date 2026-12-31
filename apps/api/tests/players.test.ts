import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGraphqlApp } from '../src/graphql.js';
import { parseSearch } from '../src/playerSearch.js';
import { calledPaths, json, routedFetch, sample, sampleHeroes, samplePlayers } from './helpers.js';

const [owl, inactive] = samplePlayers as [Record<string, unknown>, Record<string, unknown>];
const STEAM_ID64 = '76561197960266730'; // account ID 1002

interface Answer {
  data?: Record<string, unknown> | null;
  errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
}

type App = ReturnType<typeof createGraphqlApp>;

async function ask(app: App, query: string, variables: Record<string, unknown> = {}) {
  const response = await app.fetch('http://localhost/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  return (await response.json()) as Answer;
}

const SEARCH = `query ($q: String!) {
  searchPlayers(query: $q) { accountId name avatarUrl matchesLast30Days }
}`;
const search = (fetch: typeof globalThis.fetch, q: string) =>
  ask(createGraphqlApp({ fetch }), SEARCH, { q });
const ids = (answer: Answer) =>
  (answer.data?.searchPlayers as Array<{ accountId: string }>).map((p) => p.accountId);

describe('searchPlayers by name', () => {
  it('encodes the name, includes barely active players, and never forces a refetch', async () => {
    const fetch = routedFetch({ search: json(samplePlayers) });
    await search(fetch, '  a&b=c сова ');
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(url.searchParams.get('search_query')).toBe('a&b=c сова');
    expect(url.searchParams.get('min_matches_played_last_30d')).toBe('0');
    expect(url.searchParams.has('force_refetch')).toBe(false);
  });

  it("keeps the API's order and points avatars at our server", async () => {
    const answer = await search(routedFetch({ search: json(samplePlayers) }), 'night owl');
    expect(answer.data?.searchPlayers).toEqual([
      {
        accountId: '1001',
        name: 'Night Owl',
        avatarUrl: `/avatars/${'a'.repeat(40)}.jpg`,
        matchesLast30Days: 42,
      },
      {
        accountId: '1002',
        name: 'night owl',
        avatarUrl: `/avatars/${'b'.repeat(40)}.jpg`,
        matchesLast30Days: 0,
      },
    ]);
  });

  it('treats 404 as nobody found', async () => {
    const fetch = routedFetch({ search: json({ error: 'No Steam profiles found.' }, { status: 404 }) });
    const answer = await search(fetch, 'nobody');
    expect(answer).toEqual({ data: { searchPlayers: [] } });
  });

  it('does not offer real names, countries or friends', async () => {
    const fetch = routedFetch({ search: json(samplePlayers) });
    for (const field of ['realname', 'realName', 'countrycode', 'countryCode', 'friends']) {
      const answer = await ask(
        createGraphqlApp({ fetch }),
        `{ searchPlayers(query: "owl") { ${field} } }`,
      );
      expect(answer.errors?.[0]?.message).toContain('Cannot query field');
    }
    const text = JSON.stringify(await search(fetch, 'owl'));
    expect(text).not.toMatch(/PRIVATE-REAL-NAME|7777777|ZZ/);
  });

  it('skips one bad profile, and drops an avatar from an unexpected address', async () => {
    const fetch = routedFetch({
      search: json([
        { ...owl, account_id: 'x' },
        { ...inactive, avatarmedium: 'https://example.com/a.jpg' },
      ]),
    });
    const answer = await search(fetch, 'owl');
    expect(answer.data?.searchPlayers).toMatchObject([{ accountId: '1002', avatarUrl: null }]);
  });
});

describe('searchPlayers by ID', () => {
  it.each([
    ['a SteamID64', STEAM_ID64],
    ['a profile link', `https://steamcommunity.com/profiles/${STEAM_ID64}/`],
    ['a profile link without https', `steamcommunity.com/profiles/${STEAM_ID64}?l=english`],
  ])('finds an inactive player from %s, without a name search', async (_name, q) => {
    const fetch = routedFetch({ profile: json([inactive]) });
    expect(ids(await search(fetch, q))).toEqual(['1002']);
    expect(calledPaths(fetch)).toEqual(['/v1/players/steam?account_ids=1002']);
  });

  it('tries a short number as both an ID and a name, ID first, without duplicates', async () => {
    const fetch = routedFetch({ profile: json([inactive]), search: json(samplePlayers) });
    expect(ids(await search(fetch, '1002'))).toEqual(['1002', '1001']);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('still finds an inactive player by account ID when the name search finds nobody', async () => {
    const fetch = routedFetch({ profile: json([inactive]), search: json({}, { status: 404 }) });
    expect(ids(await search(fetch, '1002'))).toEqual(['1002']);
  });

  it.each([
    ['1', { accountId: 1, name: '1' }],
    ['4294967295', { accountId: 4_294_967_295, name: '4294967295' }],
    ['0', { accountId: null, name: '0' }],
    ['4294967296', { accountId: null, name: '4294967296' }],
    ['76561202255233023', { accountId: 4_294_967_295, name: null }],
  ])('reads %s correctly at the edges', (text, expected) => {
    expect(parseSearch(text)).toEqual(expected);
  });
});

describe('searchPlayers input checks', () => {
  it.each([
    ['blank text', '   ', 'Type a Steam name'],
    ['very long text', 'x'.repeat(201), 'too long'],
    ['a custom link', 'https://steamcommunity.com/id/someone', 'Custom /id/ links'],
    ['a profile link without a number', 'steamcommunity.com/profiles/someone', '17-digit'],
    ['a 17-digit number below the range', '76561197960265728', 'not a player SteamID'],
    ['a 17-digit number above the range', '76561202255233024', 'not a player SteamID'],
  ])('refuses %s without calling the API', async (_name, q, message) => {
    const fetch = routedFetch({});
    const answer = await search(fetch, q);
    expect(fetch).not.toHaveBeenCalled();
    expect(answer.errors?.[0]?.message).toContain(message);
    expect(answer.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
  });
});

describe('searchPlayers errors', () => {
  const timeout = () => Promise.reject(Object.assign(new Error('slow'), { name: 'TimeoutError' }));

  it.each([
    ['a 429 with a wait time', json({}, { status: 429, headers: { 'retry-after': '30' } }), 'RATE_LIMITED', 30],
    ['a 429 without one', json({}, { status: 429 }), 'RATE_LIMITED', undefined],
    ['a timeout', timeout, 'UPSTREAM_TIMEOUT', undefined],
    ['no connection', () => Promise.reject(new TypeError('failed')), 'UPSTREAM_UNAVAILABLE', undefined],
    ['a server error', json('oops', { status: 500 }), 'UPSTREAM_UNAVAILABLE', undefined],
    ['HTML', json('<html>'), 'UPSTREAM_BAD_DATA', undefined],
    ['only bad profiles', json([{ nope: 1 }]), 'UPSTREAM_BAD_DATA', undefined],
  ])('reports %s', async (_name, answer, code, retryAfterSeconds) => {
    const result = await search(routedFetch({ search: answer }), 'owl');
    expect(result.errors?.[0]?.extensions?.code).toBe(code);
    expect(result.errors?.[0]?.extensions?.retryAfterSeconds).toBe(retryAfterSeconds);
  });
});

describe('player', () => {
  const PLAYER = '{ player(accountId: "1002") { accountId name } }';

  it('finds an inactive player', async () => {
    const answer = await ask(createGraphqlApp({ fetch: routedFetch({ profile: json([inactive]) }) }), PLAYER);
    expect(answer.data?.player).toEqual({ accountId: '1002', name: 'night owl' });
  });

  it.each([
    ['an empty list', json([])],
    ['a 404', json({}, { status: 404 })],
    ['someone else', json([owl])],
  ])('gives nothing, not an error, for %s', async (_name, profile) => {
    const answer = await ask(createGraphqlApp({ fetch: routedFetch({ profile }) }), PLAYER);
    expect(answer).toEqual({ data: { player: null } });
  });
});

describe('hero names', () => {
  const HEROES = '{ matchHistory(accountId: "1") { matches { heroId heroName } } }';
  const history = json([31, 21, 999].map((hero_id) => ({ ...sample[0], hero_id })));
  const heroCalls = (fetch: ReturnType<typeof routedFetch>) =>
    calledPaths(fetch).filter((path) => path.includes('heroes')).length;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('includes disabled heroes, and is empty for one it does not know', async () => {
    const answer = await ask(
      createGraphqlApp({ fetch: routedFetch({ history, heroes: json(sampleHeroes) }) }),
      HEROES,
    );
    expect(answer.data?.matchHistory).toEqual({
      matches: [
        { heroId: 31, heroName: 'Lash' },
        { heroId: 21, heroName: 'Kali' },
        { heroId: 999, heroName: null },
      ],
    });
  });

  it('fetches the list once an hour, even when players load at the same time', async () => {
    const fetch = routedFetch({ history, heroes: json(sampleHeroes) });
    const app = createGraphqlApp({ fetch });
    await Promise.all([ask(app, HEROES), ask(app, HEROES)]);
    vi.setSystemTime(Date.now() + 59 * 60_000);
    await ask(app, HEROES);
    expect(heroCalls(fetch)).toBe(1);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await ask(app, HEROES);
    expect(heroCalls(fetch)).toBe(2);
  });

  it('still returns matches when the list fails, and waits a minute before asking again', async () => {
    const fetch = routedFetch({ history, heroes: json('oops', { status: 500 }) });
    const app = createGraphqlApp({ fetch });
    const answer = await ask(app, HEROES);
    expect(answer.errors).toBeUndefined();
    expect(answer.data?.matchHistory).toMatchObject({ matches: [{ heroName: null }, {}, {}] });
    await ask(app, HEROES);
    expect(heroCalls(fetch)).toBe(1);
    vi.setSystemTime(Date.now() + 61_000);
    await ask(app, HEROES);
    expect(heroCalls(fetch)).toBe(2);
  });

  it('keeps the old names when a later refresh fails', async () => {
    let works = true;
    const fetch = routedFetch({
      history,
      heroes: () => (works ? json(sampleHeroes) : json('oops', { status: 500 }))(),
    });
    const app = createGraphqlApp({ fetch });
    await ask(app, HEROES);
    works = false;
    vi.setSystemTime(Date.now() + 61 * 60_000);
    const answer = await ask(app, HEROES);
    expect(answer.data?.matchHistory).toMatchObject({ matches: [{ heroName: 'Lash' }, {}, {}] });
  });
});

describe('each lookup once per query', () => {
  it.each([
    ['searchPlayers', '{ a: searchPlayers(query: "x") { name } b: searchPlayers(query: "y") { name } }'],
    ['player', '{ a: player(accountId: "1") { name } b: player(accountId: "2") { name } }'],
    [
      'player',
      '{ player(accountId: "1") { name } ...F } fragment F on Query { b: player(accountId: "2") { name } }',
    ],
  ])('refuses repeated %s without calling the API', async (field, query) => {
    const fetch = routedFetch({});
    const answer = await ask(createGraphqlApp({ fetch }), query);
    expect(fetch).not.toHaveBeenCalled();
    expect(answer.errors?.[0]?.message).toBe(`Ask for ${field} only once per query.`);
  });
});
