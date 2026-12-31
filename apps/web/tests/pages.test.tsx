// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Match, MatchHistory, Player, PlayerSearch } from '../src/api.js';
import { App } from '../src/App.js';
import { formatDate } from '../src/format.js';

const owl: Player = { accountId: '1001', name: 'Night Owl', avatarUrl: null, matchesLast30Days: 42 };

const lash: Match = {
  id: '1',
  heroId: 31,
  heroName: 'Lash',
  startedAt: '2025-06-10T12:00:00.000Z',
  durationSeconds: 2100,
  netWorth: 42_000,
  deaths: 7,
  gameMode: 1,
  mode: 'RANKED',
  outcome: 'WIN',
  spm: 1200,
  deathsPer10: 2,
  counted: true,
  exclusionReasons: [],
};

const history = (changes: Partial<MatchHistory> = {}): MatchHistory => ({
  totalMatches: changes.matches?.length ?? 1,
  skippedInvalid: 0,
  missingFromLastUpdate: 0,
  lastUpdatedAt: '2025-06-11T12:00:00.000Z',
  nextUpdateAt: '2025-06-11T12:10:00.000Z',
  updateProblem: null,
  recentAverages: { matchesUsed: 10, spm: 1184.6, deathsPer10: 2.14 },
  matches: [lash],
  ...changes,
});

const found = (players: Player[], changes: Partial<PlayerSearch> = {}) => ({
  data: {
    searchPlayers: {
      accountId: null,
      players,
      idLookupFailed: false,
      nameLookupFailed: false,
      ...changes,
    },
  },
});

type Reply = object | Promise<object>;
const failure = (code: string, extra = {}) => ({
  errors: [{ message: `message for ${code}`, extensions: { code, ...extra } }],
});

/** Stands in for our server. Each handler gets the query variables. */
function serve(handlers: {
  search?: (query: string) => Reply;
  player?: () => Reply;
  history?: () => Reply;
}) {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { query, variables } = JSON.parse(String(init.body)) as {
      query: string;
      variables: { query: string };
    };
    const reply = query.includes('searchPlayers')
      ? handlers.search?.(variables.query)
      : query.includes('matchHistory')
        ? (handlers.history?.() ?? { data: { matchHistory: history() } })
        : (handlers.player?.() ?? { data: { player: owl } });
    if (!reply) throw new Error('unexpected request');
    return new Response(JSON.stringify(await reply));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function open(address: string) {
  render(
    <MemoryRouter initialEntries={[address]}>
      <App />
    </MemoryRouter>,
  );
}

const openHistory = (value: MatchHistory) => {
  const fetch = serve({ history: () => ({ data: { matchHistory: value } }) });
  open('/players/1001');
  return fetch;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('search', () => {
  it('works with only the keyboard and opens the chosen player', async () => {
    serve({ search: () => found([owl]) });
    open('/');
    const user = userEvent.setup();
    await user.tab(); // site name
    await user.tab(); // search box
    await user.keyboard('night owl{Enter}');
    await screen.findByText('1 player for “night owl”');
    await user.tab(); // search button
    await user.tab(); // first result
    expect(document.activeElement?.textContent).toContain('42 matches in the last 30 days');
    await user.keyboard('{Enter}');
    const heading = await screen.findByRole('heading', { level: 1, name: 'Night Owl' });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByText('ID 1001')).toBeTruthy();
  });

  it('runs a search straight from the address, and shows loading first', async () => {
    serve({ search: () => found([owl]) });
    open('/?q=night+owl');
    expect(screen.getByText('Searching...')).toBeTruthy();
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('night owl');
    const link = await screen.findByRole('link', { name: /Night Owl/ });
    expect(link.getAttribute('href')).toBe('/players/1001');
  });

  it('explains missing inactive players when nobody is found', async () => {
    serve({ search: () => found([]) });
    open('/?q=nobody');
    expect(await screen.findByText('No players found for “nobody”')).toBeTruthy();
    expect(screen.getByText(/no matches in the last 30 days/)).toBeTruthy();
  });

  it.each(['76561197960266730', 'https://steamcommunity.com/profiles/76561197960266730'])(
    'offers the player page when %s has no profile',
    async (text) => {
      serve({ search: () => found([], { accountId: '1002' }) });
      open(`/?q=${encodeURIComponent(text)}`);
      const link = await screen.findByRole('link', { name: 'Open account ID 1002 anyway' });
      expect(link.getAttribute('href')).toBe('/players/1002');
    },
  );

  it('shows the player and says so when only the name results failed', async () => {
    let broken = true;
    serve({ search: () => found([owl], { accountId: '1001', nameLookupFailed: broken }) });
    open('/?q=1001');
    expect(await screen.findByText("Name results couldn't be loaded")).toBeTruthy();
    expect(screen.getByRole('link', { name: /Night Owl/ })).toBeTruthy();
    broken = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('1 player for “1001”');
    expect(screen.queryByText("Name results couldn't be loaded")).toBeNull();
  });

  it('shows name results and a way forward when only the ID check failed', async () => {
    serve({ search: () => found([owl], { accountId: '1002', idLookupFailed: true }) });
    open('/?q=1002');
    expect(await screen.findByText("Account ID 1002 couldn't be checked")).toBeTruthy();
    expect(screen.getByRole('link', { name: /Night Owl/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open account ID 1002 anyway' })).toBeTruthy();
  });

  it('does not claim zero matches when the count is unknown', async () => {
    serve({ search: () => found([{ ...owl, matchesLast30Days: null }]) });
    open('/?q=owl');
    expect(await screen.findByText('Recent matches unknown')).toBeTruthy();
  });

  it('asks for text instead of searching for nothing', async () => {
    const fetch = serve({});
    open('/');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByRole('alert').textContent).toContain('Type a Steam name');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not let a slow earlier search replace a newer one', async () => {
    let answerSlow: (value: object) => void = () => {};
    const slow = new Promise<object>((resolve) => (answerSlow = resolve));
    const fetch = serve({
      search: (query) =>
        query === 'slow' ? slow : found([{ ...owl, name: 'Fast Player' }]),
    });
    open('/?q=slow');
    const user = userEvent.setup();
    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'fast{Enter}');
    await screen.findByText('Fast Player');
    answerSlow(found([{ ...owl, name: 'Slow Player' }]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('Fast Player')).toBeTruthy();
    expect(screen.queryByText('Slow Player')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('searches again when the same text is submitted again', async () => {
    const fetch = serve({ search: () => found([owl]) });
    open('/?q=owl');
    await screen.findByText('Night Owl');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it('shows more players without another request, and moves focus to the first new one', async () => {
    const players = Array.from({ length: 25 }, (_, i) => ({ ...owl, accountId: String(i + 1), name: `P${i + 1}` }));
    const fetch = serve({ search: () => found(players) });
    open('/?q=p');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Show 5 more' }));
    expect(document.activeElement?.textContent).toContain('P21');
    expect(screen.queryByRole('button', { name: /Show/ })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('errors', () => {
  it.each([
    ['RATE_LIMITED', { retryAfterSeconds: 30 }, 'Too many requests right now', 'Try again in 30 seconds.'],
    ['RATE_LIMITED', {}, 'Too many requests right now', 'Wait a minute'],
    ['UPSTREAM_TIMEOUT', { retryAfterSeconds: 61 }, "The Deadlock API isn't working right now", 'Try again in 2 minutes.'],
    ['DATABASE_UNAVAILABLE', {}, "This app's database isn't running", 'npm run db:up'],
    ['DATABASE_LOGIN_FAILED', {}, "This app can't log in to its database", 'Check PGPASSWORD in .env.'],
    ['SYNC_IN_PROGRESS', { retryAfterSeconds: 58 }, "This player's matches are still loading", 'a few seconds'],
    ['UPSTREAM_TIMEOUT', {}, "The Deadlock API isn't working right now", "isn't a problem with your search"],
    ['UPSTREAM_UNAVAILABLE', {}, "The Deadlock API isn't working right now", "isn't a problem with your search"],
    ['UPSTREAM_BAD_DATA', {}, "The Deadlock API isn't working right now", "isn't a problem with your search"],
    ['INTERNAL_SERVER_ERROR', {}, 'Something went wrong in this app', 'our fault'],
  ])('explains %s %o on both pages, and Try again works', async (code, extra, title, body) => {
    for (const address of ['/?q=owl', '/players/1001']) {
      let broken = true;
      serve({
        search: () => (broken ? failure(code, extra) : found([owl])),
        history: () => (broken ? failure(code, extra) : { data: { matchHistory: history() } }),
      });
      open(address);
      expect(await screen.findByRole('heading', { name: title })).toBeTruthy();
      expect(screen.getByRole('status').textContent).toContain(body);
      broken = false;
      await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText(address === '/?q=owl' ? '1 player for “owl”' : 'Lash')).toBeTruthy();
      cleanup();
    }
  });

  it.each([
    ['nothing answers', () => Promise.reject(new TypeError('failed'))],
    ['the answer is not JSON', () => Promise.resolve(new Response('', { status: 500 }))],
  ])('says our own server is off when %s', async (_name, fetch) => {
    vi.stubGlobal('fetch', vi.fn(fetch));
    open('/?q=owl');
    expect(await screen.findByText("Can't reach this app's server")).toBeTruthy();
    expect(screen.getByText('npm run dev')).toBeTruthy();
  });

  it('shows why a search was refused, without Try again', async () => {
    serve({ search: () => failure('BAD_USER_INPUT') });
    open('/?q=steamcommunity.com/id/x');
    expect(await screen.findByText('message for BAD_USER_INPUT')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('explains a player link that is not valid', async () => {
    serve({ player: () => failure('BAD_USER_INPUT'), history: () => failure('BAD_USER_INPUT') });
    open('/players/abc');
    expect(await screen.findByRole('heading', { name: /link isn’t valid/ })).toBeTruthy();
  });

  it('has a page for unknown addresses', () => {
    open('/nope');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
  });
});

describe('Try again after a full outage', () => {
  it('brings back the name as well as the matches', async () => {
    let broken = true;
    serve({
      player: () => (broken ? failure('UPSTREAM_UNAVAILABLE') : { data: { player: owl } }),
      history: () => (broken ? failure('UPSTREAM_UNAVAILABLE') : { data: { matchHistory: history() } }),
    });
    open('/players/1001');
    const button = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByRole('heading', { level: 1, name: 'Player 1001' })).toBeTruthy();
    broken = false;
    await userEvent.setup().click(button);
    await screen.findByText('Lash');
    expect(await screen.findByRole('heading', { level: 1, name: 'Night Owl' })).toBeTruthy();
  });
});

describe('player page', () => {
  it('opens directly from its address, which is what a refresh does', async () => {
    serve({});
    open('/players/1001');
    expect(screen.getByText('Loading matches...')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 1, name: 'Night Owl' })).toBeTruthy();
    expect(await screen.findByText('Lash')).toBeTruthy();
  });

  it('shows all nine fields for a match, with the key stats marked as the biggest', async () => {
    openHistory(history());
    await screen.findByText('Lash');
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Hero', 'Date', 'Mode', 'Result', 'Length', 'Souls', 'Souls/min', 'Deaths', 'Deaths/10 min',
    ]);
    const cells = screen.getAllByRole('cell');
    expect(cells.map((cell) => cell.textContent)).toEqual([
      'Lash',
      expect.stringContaining('2025'),
      'Ranked',
      '▲ Win',
      '35:00',
      '42,000 souls',
      '1,200 souls/min',
      '7 deaths',
      '2.0 deaths/10 min',
    ]);
    expect(cells.flatMap((cell, i) => (cell.classList.contains('key-stat') ? [i] : []))).toEqual([6, 8]);
    expect(screen.queryByText('Not counted:')).toBeNull();
  });

  it("shows the server's averages above the matches, not its own", async () => {
    openHistory(history());
    const section = (await screen.findByRole('heading', { name: 'Last 10 counted matches' })).closest('section')!;
    expect(within(section).getByText('1,185')).toBeTruthy();
    expect(within(section).getByText('2.1')).toBeTruthy();
    const table = screen.getByRole('table');
    expect(section.compareDocumentPosition(table)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it.each([
    [6, 'Based on 6 counted matches (fewer than 10 available)'],
    [1, 'Based on 1 counted match (fewer than 10 available)'],
  ])('says when the average uses only %i', async (matchesUsed, title) => {
    openHistory(history({ recentAverages: { matchesUsed, spm: 1000, deathsPer10: 2 } }));
    expect(await screen.findByRole('heading', { name: title })).toBeTruthy();
  });

  it('says when no matches count, but still lists them', async () => {
    openHistory(
      history({
        recentAverages: { matchesUsed: 0, spm: null, deathsPer10: null },
        matches: [
          { ...lash, gameMode: 4, mode: 'OTHER', counted: false, exclusionReasons: ['short_match', 'invalid_game_mode'] },
        ],
      }),
    );
    expect(await screen.findByText('No counted matches yet, so there is no average to show.')).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Street Brawl' })).toBeTruthy();
    expect(screen.getByText('Not counted:').parentElement?.textContent).toBe(
      'Not counted: Shorter than 10 minutes; Street Brawl, not standard or ranked',
    );
  });

  it('says when there are no matches', async () => {
    openHistory(history({ matches: [], recentAverages: { matchesUsed: 0, spm: null, deathsPer10: null } }));
    expect(await screen.findByText('No matches found for this player')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('warns about damaged matches, and still shows the rest', async () => {
    openHistory(history({ skippedInvalid: 2 }));
    expect(await screen.findByText(/^2 matches in the last answer .* could not be saved/)).toBeTruthy();
    expect(screen.getByText('Lash')).toBeTruthy();
  });

  it.each([
    ['2025-06-11T12:00:00.000Z', /^Last updated .*2025.*\.$/],
    [null, 'These matches have not been fully updated yet.'],
  ])('says when the matches were last updated (%s), with no warnings', async (lastUpdatedAt, text) => {
    openHistory(history({ lastUpdatedAt }));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it.each([
    ['RATE_LIMITED', 'is busy,'],
    ['UPSTREAM_TIMEOUT', 'did not answer in time'],
    ['UPSTREAM_UNAVAILABLE', 'working right now'],
    ['UPSTREAM_BAD_DATA', 'data we could not use'],
    ['STALE_COPY', 'sent an older list'],
    ['EMPTY_ANSWER', 'sent no matches this time'],
  ] as const)('shows saved matches and the next check after %s', async (updateProblem, reason) => {
    openHistory(history({ updateProblem }));
    expect(await screen.findByText('These matches may be out of date')).toBeTruthy();
    const notice = screen.getByRole('status').textContent;
    expect(notice).toContain(reason);
    expect(notice).toMatch(/Reload after .*2025.* to check again\./);
    expect(screen.getByText('Lash')).toBeTruthy();
    expect(screen.getByText(/^Last updated/)).toBeTruthy();
  });

  it.each([
    ['2025-06-11T12:05:50.000Z', '2025-06-11T12:06:00.000Z'],
    ['2025-06-11T12:05:00.001Z', '2025-06-11T12:06:00.000Z'],
    ['2025-06-11T12:59:01.000Z', '2025-06-11T13:00:00.000Z'],
    ['2025-06-11T12:05:00.000Z', '2025-06-11T12:05:00.000Z'],
  ])('never says to reload too early: %s becomes %s', async (nextUpdateAt, shown) => {
    openHistory(history({ updateProblem: 'UPSTREAM_TIMEOUT', nextUpdateAt }));
    await screen.findByText('These matches may be out of date');
    expect(screen.getByRole('status').textContent).toContain(`Reload after ${formatDate(shown)} to`);
  });

  it('shows one consistent notice when there are no matches and the latest check failed', async () => {
    openHistory(history({ matches: [], updateProblem: 'UPSTREAM_TIMEOUT' }));
    await screen.findByText('No matches found for this player');
    const notice = screen.getByRole('status');
    expect(notice.textContent).not.toMatch(/saved matches|out of date/);
    expect(notice.textContent).toMatch(/The latest check failed: .*did not answer in time/);
    expect(notice.textContent).toMatch(/Last successful check: .*2025/);
    expect(notice.textContent).toMatch(/Reload after .*2025/);
    expect(within(notice).getAllByRole('heading')).toHaveLength(1);
  });

  it.each([
    [1, 'Includes 1 saved match that wasn’t in the latest update.'],
    [10, 'Includes 10 saved matches that weren’t in the latest update.'],
  ])('mentions %i absent matches in plain small text, not as a warning', async (missingFromLastUpdate, text) => {
    openHistory(history({ missingFromLastUpdate }));
    const note = await screen.findByText(new RegExp(text));
    expect(note.className).toBe('muted');
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('works without a profile or hero names, and shows a dash for missing stats', async () => {
    serve({
      player: () => failure('UPSTREAM_UNAVAILABLE'),
      history: () => ({
        data: { matchHistory: history({ matches: [{ ...lash, heroName: null, spm: null, deathsPer10: null }] }) },
      }),
    });
    open('/players/1001');
    expect(await screen.findByText('Hero 31')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Player 1001' })).toBeTruthy();
    expect(screen.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(
      expect.arrayContaining(['– souls/min', '– deaths/10 min']),
    );
  });

  it("keeps the server's order and shows more without another request", async () => {
    const matches = Array.from({ length: 60 }, (_, i) => ({ ...lash, id: String(i), heroName: `Hero no. ${i}` }));
    const fetch = openHistory(history({ matches, totalMatches: 1500 }));
    expect(await screen.findByText(/The newest 60 of 1,500 matches/)).toBeTruthy();
    const heroes = () => screen.getAllByText(/^Hero no\./).map((cell) => cell.textContent);
    expect(heroes()).toEqual(matches.slice(0, 50).map((m) => m.heroName));
    const calls = fetch.mock.calls.length;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show 10 more' }));
    expect(heroes()).toHaveLength(60);
    expect(document.activeElement?.textContent).toContain('Hero no. 50');
    expect(fetch.mock.calls.length).toBe(calls);
  });
});
