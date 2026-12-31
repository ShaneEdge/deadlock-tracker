// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Goal, GoalStart, Match, MatchHistory, MidGame, MidGameMode, Player, PlayerSearch, WinRate } from '../src/api.js';
import { App } from '../src/App.js';
import { formatDate, parseTarget } from '../src/format.js';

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

const winRate = (changes: Partial<WinRate> = {}): WinRate => ({
  wins: 13,
  losses: 11,
  noResult: 0,
  winPercent: 1300 / 24,
  smallSample: false,
  ...changes,
});
const noWinRate = winRate({ wins: 0, losses: 0, winPercent: null });

const history = (changes: Partial<MatchHistory> = {}): MatchHistory => ({
  totalMatches: changes.matches?.length ?? 1,
  skippedInvalid: 0,
  missingFromLastUpdate: 0,
  lastUpdatedAt: '2025-06-11T12:00:00.000Z',
  nextUpdateAt: '2025-06-11T12:10:00.000Z',
  updateProblem: null,
  recentAverages: { matchesUsed: 10, spm: 1184.6, deathsPer10: 2.14 },
  winRates: { standard: winRate(), ranked: winRate() },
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

const goalStart: GoalStart = {
  matchesNeeded: 5,
  suggestedHeroId: 31,
  options: [
    { heroId: null, heroName: null, countedMatches: 243, matchesUsed: 20, spm: 1290.39, deathsPer10: 1.288, firstMatchAt: '2025-06-01T12:00:00.000Z', lastMatchAt: '2025-06-10T12:00:00.000Z' },
    { heroId: 31, heroName: 'Lash', countedMatches: 12, matchesUsed: 12, spm: 1251.15, deathsPer10: 1.169, firstMatchAt: '2025-05-01T12:00:00.000Z', lastMatchAt: '2025-06-10T12:00:00.000Z' },
    { heroId: 72, heroName: 'Solomon', countedMatches: 3, matchesUsed: 3, spm: null, deathsPer10: null, firstMatchAt: null, lastMatchAt: null },
  ],
};

const goal = (changes: Partial<Goal> = {}): Goal => ({
  id: 'goal-1',
  metric: 'SPM',
  heroId: null,
  heroName: null,
  target: 1400,
  baseline: 1290.39,
  createdAt: '2025-06-11T12:00:00.000Z',
  status: 'ACTIVE',
  newMatches: 6,
  matchesNeeded: 4,
  matchesToMeet: 10,
  current: 1350,
  progressPercent: 54.38,
  comparedToStart: 'BETTER',
  atTarget: false,
  metAt: null,
  ...changes,
});

const midGameMode = (
  [keptWins, kept]: [number, number],
  [behindWins, behind]: [number, number],
  conclusion: MidGameMode['conclusion'],
): MidGameMode => {
  const group = (wins: number, matches: number) => ({
    wins,
    matches,
    winPercent: matches === 0 ? null : (wins * 100) / matches,
    sharePercent: kept + behind === 0 ? null : (matches * 100) / (kept + behind),
  });
  return { keptUp: group(keptWins, kept), fellBehind: group(behindWins, behind), conclusion };
};
const noMidGame = midGameMode([0, 0], [0, 0], 'NO_MATCHES');
const midGame = (changes: Partial<MidGame> = {}): MidGame => ({
  matchesChecked: 100,
  notLoaded: 0,
  withoutData: 0,
  problem: null,
  retryAfterSeconds: 0,
  canLoadMore: false,
  standard: midGameMode([33, 55], [7, 30], 'WINS_LESS_COMMON'),
  ranked: midGameMode([5, 12], [1, 3], 'TOO_FEW'),
  ...changes,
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
  goal?: () => Reply;
  midGame?: (variables: { savedOnly?: boolean }) => Reply;
  start?: () => Reply;
  owner?: () => Reply;
  setGoal?: (variables: Record<string, unknown>) => Reply;
  endGoal?: () => Reply;
}) {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { query, variables } = JSON.parse(String(init.body)) as {
      query: string;
      variables: { query: string; savedOnly?: boolean };
    };
    const reply = query.includes('midGame(')
      ? (handlers.midGame?.(variables) ?? { data: { midGame: midGame() } })
      : query.includes('startOwner')
      ? (handlers.owner?.() ?? { data: { startOwner: true } })
      : query.includes('setGoal(')
        ? handlers.setGoal?.(variables)
        : query.includes('endGoal(')
          ? handlers.endGoal?.()
          : query.includes('goalStart(')
            ? (handlers.start?.() ?? { data: { goalStart } })
            : query.includes('goal(')
              ? (handlers.goal?.() ?? { data: { goal: null } })
              : query.includes('searchPlayers')
      ? handlers.search?.(variables.query)
      : query.includes('matchHistory')
        ? (handlers.history?.() ?? { data: { matchHistory: history() } })
        : (handlers.player?.() ?? { data: { player: owl } });
    if (!reply) throw new Error('unexpected request');
    return new Response(JSON.stringify(await reply));
  });
  vi.stubGlobal('fetch', fetch);
  // jsdom has no locks. saveGoal.test.ts covers tabs taking turns.
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, work: () => unknown) => work() },
  });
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

/** The page's own messages. The mid game has a separate status further down. */
const pageStatus = () => screen.getAllByRole('status')[0]!;

const openGoal = async (value: Goal) => {
  serve({ goal: () => ({ data: { goal: value } }) });
  open('/players/1001');
  return (await screen.findByRole('heading', { name: /^Your goal/ })).closest('section')!;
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
      expect(pageStatus().textContent).toContain(body);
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
    expect(pageStatus().textContent).toBe('');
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
    const notice = pageStatus().textContent;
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
    expect(pageStatus().textContent).toContain(`Reload after ${formatDate(shown)} to`);
  });

  it('shows one consistent notice when there are no matches and the latest check failed', async () => {
    openHistory(history({ matches: [], updateProblem: 'UPSTREAM_TIMEOUT' }));
    await screen.findByText('No matches found for this player');
    const notice = pageStatus();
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
    expect(pageStatus().textContent).toBe('');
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
    await screen.findByLabelText('Target'); // the goal form has finished loading
    const calls = fetch.mock.calls.length;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show 10 more' }));
    expect(heroes()).toHaveLength(60);
    expect(document.activeElement?.textContent).toContain('Hero no. 50');
    expect(fetch.mock.calls.length).toBe(calls);
  });
});

describe('win rates', () => {
  const openRates = async (standard: WinRate, ranked: WinRate) => {
    openHistory(history({ winRates: { standard, ranked } }));
    return (await screen.findByRole('heading', { name: 'Win rates' })).closest('section')!;
  };

  it('shows both modes, and the small-sample note only where it applies', async () => {
    const section = await openRates(
      winRate(),
      winRate({ wins: 1, losses: 1, winPercent: 50, smallSample: true }),
    );
    const [standard, ranked] = [...section.querySelectorAll('dl > div')].map((div) => div.textContent);
    expect(standard).toBe('Standard54.2%(13 wins, 11 losses)');
    expect(ranked).toBe('Ranked50.0%(1 win, 1 loss)Small sample: fewer than 20 results');
  });

  it('says there are no results instead of showing 0%', async () => {
    const section = await openRates({ ...noWinRate, noResult: 2 }, noWinRate);
    expect(within(section).getByText('No standard wins or losses recorded yet')).toBeTruthy();
    expect(within(section).getByText('No ranked matches yet')).toBeTruthy();
    expect(section.textContent).not.toContain('%');
  });

  it('keeps one line visible and the rest behind a closed control', async () => {
    const section = await openRates(winRate({ noResult: 53 }), winRate({ noResult: 1 }));
    const line = within(section).getByText('All saved matches with a recorded win or loss.');
    expect(line.closest('details')).toBeNull();
    // A native control, so the browser handles the keyboard.
    const details = within(section).getByText('How this is counted').closest('details')!;
    expect(details.open).toBe(false);
    expect([...details.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
      'Short matches count.',
      'Street Brawl and other modes don’t count.',
      'The game usually records matches the player left early without a win or loss, so they’re usually left out.',
      '53 standard matches and 1 ranked match had no win or loss recorded, so they are left out.',
    ]);
  });
});

describe('mid game', () => {
  const HEADING = 'Mid game, 20 to 30 minutes';
  const section = async () =>
    (await screen.findByRole('heading', { name: HEADING })).closest('section')!;
  const openMidGame = async (value: MidGame) => {
    serve({ midGame: () => ({ data: { midGame: value } }) });
    open('/players/1001');
    const found = await section();
    await waitFor(() => expect(found.textContent).not.toContain('Loading'));
    return found;
  };
  const modes = (found: HTMLElement) =>
    [...found.querySelectorAll('dl > div')].map((div) =>
      [...div.children].map((child) => child.textContent),
    );

  it('shows both groups for each mode, with shares that add up', async () => {
    const found = await openMidGame(midGame());
    expect(modes(found)).toEqual([
      ['Kept up', '60% wins', '33 wins in 55 matches', '65% of matches'],
      ['Fell more than 10% behind', '23% wins', '7 wins in 30 matches', '35% of matches'],
      ['Kept up', '5 wins in 12 matches'],
      ['Fell more than 10% behind', '1 win in 3 matches'],
    ]);
    expect(within(found).getByText('Wins were less common when this player fell behind here, but that can also be because the match was already going badly.')).toBeTruthy();
    expect(within(found).getByText('Too few matches to say. Each group needs 20.')).toBeTruthy();
    expect(within(found).getByText('Latest 100 counted matches that reached 30 minutes.')).toBeTruthy();
    expect(within(found).queryByRole('button')).toBeNull();
  });

  it.each<[string, Partial<MidGame>, string]>([
    ['no clear difference', { standard: midGameMode([12, 20], [10, 20], 'NO_CLEAR_DIFFERENCE') }, 'The win rate was not clearly different when this player fell behind here.'],
    ['more wins when behind', { standard: midGameMode([4, 20], [16, 20], 'WINS_MORE_COMMON') }, 'Wins were more common when this player fell behind here, but these numbers can’t say why.'],
    ['a mode without matches', { ranked: noMidGame }, 'No ranked matches to compare yet.'],
    ['nothing long enough', { matchesChecked: 0, standard: noMidGame, ranked: noMidGame }, 'No counted matches have reached 30 minutes yet.'],
    ['missing data', { withoutData: 4 }, '4 of them have no mid-game data, so they are left out.'],
    ['rate limited', { notLoaded: 12, problem: 'RATE_LIMITED', retryAfterSeconds: 100 }, '12 matches could not be loaded: the Deadlock API is busy. Try again in 2 minutes.'],
    ['a timeout', { notLoaded: 1, problem: 'UPSTREAM_TIMEOUT', retryAfterSeconds: 60 }, '1 match could not be loaded: the Deadlock API did not answer in time. Try again in 1 minute.'],
    ['an outage', { notLoaded: 2, problem: 'UPSTREAM_UNAVAILABLE', retryAfterSeconds: 0 }, 'the Deadlock API isn’t working right now. Try again now.'],
    ['bad data', { notLoaded: 2, problem: 'UPSTREAM_BAD_DATA', retryAfterSeconds: 60 }, 'the Deadlock API sent data this app could not use.'],
    ['an empty answer', { notLoaded: 9, problem: 'EMPTY_ANSWER', retryAfterSeconds: 3600 }, '9 matches could not be loaded: the Deadlock API did not send them. Try again in 60 minutes.'],
    ['another request loading them', { notLoaded: 100, problem: 'IN_PROGRESS', retryAfterSeconds: 40, standard: noMidGame, ranked: noMidGame }, '100 matches are still being loaded. Try again in 40 seconds.'],
  ])('explains %s, without talking to the reader as the player', async (_name, changes, text) => {
    const found = await openMidGame(midGame(changes));
    expect(found.textContent).toContain(text);
    expect(found.textContent).not.toMatch(/\byou(r|rs|’re|’ve)?\b/i);
    expect(found.textContent).not.toContain('–%');
  });

  it('shows no numbers when nothing is saved and loading failed', async () => {
    const found = await openMidGame(
      midGame({ notLoaded: 100, problem: 'RATE_LIMITED', standard: noMidGame, ranked: noMidGame }),
    );
    expect(found.querySelector('dl')).toBeNull();
    expect(found.textContent).not.toContain('to compare yet');
  });

  it('never holds up the matches or the goal', async () => {
    serve({ midGame: () => new Promise(() => {}) });
    open('/players/1001');
    expect(await screen.findByRole('heading', { name: 'Matches' })).toBeTruthy();
    expect(await screen.findByLabelText(/hero/i)).toBeTruthy();
    const loading = screen.getByText(/^Loading mid game/);
    expect(loading.closest('[role="status"]')).toBeTruthy();
  });

  it('fails alone, and Try again works by keyboard and moves focus to the heading', async () => {
    let calls = 0;
    serve({
      midGame: () =>
        ++calls === 1 ? failure('DATABASE_UNAVAILABLE') : { data: { midGame: midGame() } },
    });
    open('/players/1001');
    const found = await section();
    const message = await within(found).findByText('The mid game could not be loaded.');
    expect(message.closest('[role="status"]')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Matches' })).toBeTruthy();

    within(found).getByRole('button', { name: 'Try again' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement?.textContent).toBe(HEADING);
    expect(await within(found).findByText('60% wins')).toBeTruthy();
  });

  it('shows saved numbers at once while newer matches load', async () => {
    let finish: (reply: object) => void = () => {};
    serve({
      midGame: ({ savedOnly }) =>
        savedOnly
          ? { data: { midGame: midGame({ notLoaded: 1, problem: 'IN_PROGRESS', canLoadMore: true }) } }
          : new Promise<object>((resolve) => (finish = resolve)),
    });
    open('/players/1001');
    const found = await section();
    expect(await within(found).findByText('60% wins')).toBeTruthy();
    expect(within(found).getByText('Loading 1 more match...')).toBeTruthy();
    expect(within(found).queryByRole('button')).toBeNull();
    finish({ data: { midGame: midGame({ standard: midGameMode([40, 50], [7, 30], 'WINS_LESS_COMMON') }) } });
    expect(await within(found).findByText('80% wins')).toBeTruthy();
    expect(found.textContent).not.toContain('Loading');
  });

  it('keeps the numbers on screen during Try again, and when it fails', async () => {
    const partly = { data: { midGame: midGame({ notLoaded: 12, problem: 'RATE_LIMITED', canLoadMore: true }) } };
    let retried = false;
    let fail: (reply: object) => void = () => {};
    serve({
      midGame: () => (retried ? new Promise<object>((resolve) => (fail = resolve)) : partly),
    });
    open('/players/1001');
    const found = await section();
    const button = await within(found).findByRole('button', { name: 'Try again' });
    retried = true;
    await userEvent.click(button);
    expect(within(found).getByText('60% wins')).toBeTruthy();
    fail(failure('DATABASE_UNAVAILABLE'));
    expect(await within(found).findByText('The newest matches could not be loaded.')).toBeTruthy();
    expect(within(found).getByText('60% wins')).toBeTruthy();
    expect(within(found).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('keeps the explanation behind a native control', async () => {
    const found = await openMidGame(midGame());
    const details = within(found).getByText('How this is counted').closest('details')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('not what caused a win or loss');
  });
});

describe('setting a goal', () => {
  const openForm = async (handlers: Parameters<typeof serve>[0] = {}) => {
    const fetch = serve(handlers);
    open('/players/1001');
    const box = await screen.findByLabelText<HTMLInputElement>('Target');
    return { fetch, box, form: box.closest('section')!, user: userEvent.setup() };
  };
  const sentTo = (fetch: ReturnType<typeof serve>, name: string) =>
    fetch.mock.calls.filter(([, init]) => String(init.body).includes(name));

  it('shows the start, the hero tip and the cookie warning before anything is saved', async () => {
    const { form } = await openForm();
    expect(form.textContent).toContain('Your starting average: 1,290 souls per minute');
    expect(form.textContent).toMatch(/From your latest 20 counted matches, .*2025 – .*2025\. It is saved once/);
    expect(form.textContent).toContain('choosing one is a fairer test. You’ve played Lash the most lately.');
    expect(form.textContent).toContain('If you clear your cookies, you lose access to it');
    expect(form.textContent).toContain('Only matches you start after saving will count.');
  });

  it('updates the start when the hero or stat changes, and says when there are too few matches', async () => {
    const { form, user } = await openForm();
    await user.selectOptions(screen.getByLabelText('Hero'), '31');
    expect(form.textContent).toContain('Your starting average: 1,251');
    await user.click(screen.getByLabelText('Deaths per 10 minutes'));
    expect(form.textContent).toContain('Your starting average: 1.17 deaths per 10 minutes');
    expect(form.textContent).toContain('Must be lower than 1.17.');
    await user.selectOptions(screen.getByLabelText('Hero'), '72');
    expect(form.textContent).toContain('You need 5 counted matches on Solomon to set this goal. You have 3.');
    expect(screen.queryByRole('button', { name: 'Save goal' })).toBeNull();
  });

  it.each([
    ['Souls per minute', '1290', 'must be higher than your starting average of 1,290'],
    ['Souls per minute', 'abc', 'Type a whole number'],
    ['Deaths per 10 minutes', '1.29', 'must be lower than your starting average of 1.29'],
    ['Deaths per 10 minutes', '1.234', 'up to 2 decimals'],
  ])('refuses %s with target %s', async (stat, text, message) => {
    const { fetch, box, user } = await openForm();
    await user.click(screen.getByLabelText(stat));
    await user.type(box, `${text}{Enter}`);
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(document.activeElement).toBe(box);
    expect(sentTo(fetch, 'setGoal')).toEqual([]);
  });

  it('works by keyboard, and shows the goal as loaded again from the server', async () => {
    let saved: Goal | null = null;
    const setGoal = vi.fn(() => {
      saved = goal({ newMatches: 0, current: null, progressPercent: null, comparedToStart: null });
      return { data: { setGoal: saved } };
    });
    const { fetch, box, user } = await openForm({ goal: () => ({ data: { goal: saved } }), setGoal });
    await user.type(box, '1,400{Enter}');
    const heading = await screen.findByRole('heading', { name: 'Your goal: 1,400 souls per minute, all heroes' });
    expect(document.activeElement).toBe(heading);
    expect(setGoal).toHaveBeenCalledWith({
      accountId: '1001', metric: 'SPM', heroId: null, target: 1400, expectedBaseline: 1290.39,
    });
    const order = fetch.mock.calls.map(([, init]) => /startOwner|setGoal\(| goal\(/.exec(String(init.body))?.[0]);
    expect(order.filter(Boolean)).toEqual([' goal(', 'startOwner', 'setGoal(', ' goal(']);
  });

  it('says so when the browser did not keep the cookie, and keeps what was typed', async () => {
    const { box, user } = await openForm({ setGoal: () => failure('COOKIE_NOT_KEPT') });
    await user.type(box, '1400{Enter}');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This browser didn’t keep the cookie');
    expect(alert.textContent).toContain('Your goal can’t be shown here. Nothing was saved.');
    expect(alert.textContent).toContain('Check your cookie settings or try another browser.');
    expect(box.value).toBe('1400');
    expect(screen.queryByRole('heading', { name: /^Your goal/ })).toBeNull();
  });

  it('says so when the saved goal cannot be loaded again, without claiming nothing was saved', async () => {
    const { box, user } = await openForm({ setGoal: () => ({ data: { setGoal: goal() } }) });
    await user.type(box, '1400{Enter}');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This browser didn’t keep the cookie');
    expect(alert.textContent).not.toContain('Nothing was saved');
    expect(box.value).toBe('1400');
  });

  it('shows the database message, not the cookie one, when that is why loading again failed', async () => {
    let calls = 0;
    const { box, user } = await openForm({
      goal: () => (++calls === 1 ? { data: { goal: null } } : calls < 4 ? failure('DATABASE_UNAVAILABLE') : { data: { goal: goal() } }),
      setGoal: () => ({ data: { setGoal: goal() } }),
    });
    await user.type(box, '1400{Enter}');
    expect(await screen.findByText("This app's database isn't running")).toBeTruthy();
    expect(screen.queryByText(/keep the cookie/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: /^Your goal/ })).toBeTruthy();
  });

  it('keeps what was typed when the database stops while saving', async () => {
    const { box, user } = await openForm({ setGoal: () => failure('DATABASE_UNAVAILABLE') });
    await user.type(box, '1400{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain("This app's database isn't running");
    expect(box.value).toBe('1400');
  });

  it('shows the new average when it changed, and saves nothing', async () => {
    let start = goalStart;
    const { box, form, user } = await openForm({
      start: () => ({ data: { goalStart: start } }),
      setGoal: () => {
        start = { ...goalStart, options: [{ ...goalStart.options[0]!, spm: 1301.2 }] };
        return failure('START_CHANGED');
      },
    });
    await user.type(box, '1400{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain('It was 1,290 and is now 1,301');
    expect(form.textContent).toContain('Your starting average: 1,301');
    expect(box.value).toBe('1400');
  });

  it('offers to show a goal that was set in another tab', async () => {
    let saved: Goal | null = null;
    const { box, user } = await openForm({
      goal: () => ({ data: { goal: saved } }),
      setGoal: () => {
        saved = goal();
        return failure('GOAL_ALREADY_SET');
      },
    });
    await user.type(box, '1500{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Show my goal' }));
    expect(await screen.findByRole('heading', { name: /^Your goal: 1,400/ })).toBeTruthy();
  });
});

describe('the cookie warning', () => {
  it.each(['ended in another tab', 'met and being replaced'])(
    'is not shown for a goal that was loaded fine after a brief failure, then %s',
    async (what) => {
      const isMet = what.startsWith('met');
      const saved = goal(isMet ? { status: 'MET', metAt: '2025-06-20T12:00:00.000Z' } : {});
      // Nothing yet; the check after saving fails; loading again works; later the goal is gone.
      const answers = [{ data: { goal: null } }, failure('SERVER_OFF'), { data: { goal: saved } }];
      serve({
        goal: () => answers.shift() ?? { data: { goal: null } },
        setGoal: () => ({ data: { setGoal: goal() } }),
        endGoal: () => failure('GOAL_NOT_FOUND'),
      });
      open('/players/1001');
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText('Target'), '1400{Enter}');
      await screen.findByRole('heading', { name: /^Your goal/ });
      if (isMet) {
        await user.click(screen.getByRole('button', { name: 'Set a new goal' }));
      } else {
        await user.click(screen.getByRole('button', { name: 'End goal' }));
        await user.click(screen.getByRole('button', { name: 'End goal' }));
      }
      await screen.findByLabelText('Target');
      expect(screen.queryByText(/keep the cookie/)).toBeNull();
    },
  );
});

describe('an existing goal', () => {
  it.each<[string, Partial<Goal>, string[]]>([
    ['progress', {}, ['Start1,290', 'Current1,350', 'Target1,400', '54%', '6 new matches count so far.', 'Better than']],
    ['too few matches', { newMatches: 2, current: null, progressPercent: null, comparedToStart: null }, ['Current–', 'Not enough matches yet: 2 of 4 new matches played.']],
    ['worse', { current: 1262, progressPercent: 0, comparedToStart: 'WORSE' }, ['You’re doing worse than when you started: 1,262 now, 1,290 then.', '0%']],
    ['worse by too little to see', { current: 1290.1, progressPercent: 0, comparedToStart: 'WORSE' }, ['About the same as when you started.']],
    ['at the target early', { current: 1412, progressPercent: 100, atTarget: true }, ['At your target. 4 more matches to confirm it.', '100%']],
    ['just short', { newMatches: 12, current: 1399.8, progressPercent: 99.8 }, ['Just short of your target.', '99%', 'Current uses the latest 10.']],
    ['met', { status: 'MET', newMatches: null, current: 1412, progressPercent: 100, atTarget: true, metAt: '2025-06-20T12:00:00.000Z' }, ['Goal met on', 'You averaged 1,412 over 10 matches. It stays met']],
    ['deaths on one hero', { metric: 'DEATHS_PER_10', heroId: 31, heroName: 'Lash', target: 1, baseline: 1.288, current: 1.144 }, ['Your goal: 1.00 deaths per 10 minutes, Lash', 'Start1.29', 'Current1.14']],
  ])('shows %s', async (_name, changes, texts) => {
    const section = await openGoal(goal(changes));
    for (const text of texts) expect(section.textContent).toContain(text);
  });

  it('asks before ending, then offers the form', async () => {
    const endGoal = vi.fn(() => ({ data: { endGoal: null } }));
    serve({ goal: () => ({ data: { goal: goal() } }), endGoal });
    open('/players/1001');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'End goal' }));
    expect(screen.getByText(/End this goal\?/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(endGoal).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'End goal' }));
    await user.click(screen.getByRole('button', { name: 'End goal' }));
    expect(await screen.findByRole('heading', { name: 'Set a goal' })).toBeTruthy();
  });

  it('lets a met goal be replaced, but not ended', async () => {
    await openGoal(goal({ status: 'MET', metAt: '2025-06-20T12:00:00.000Z' }));
    expect(screen.queryByRole('button', { name: 'End goal' })).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Set a new goal' }));
    expect(await screen.findByLabelText('Target')).toBeTruthy();
  });
});

describe('reading a typed target', () => {
  it.each([
    ['SPM', '1400', 1400],
    ['SPM', ' 1,400 ', 1400],
    ['SPM', '14.5', null],
    ['SPM', '10001', null],
    ['SPM', '0', null],
    ['DEATHS_PER_10', '1.25', 1.25],
    ['DEATHS_PER_10', '1,25', 1.25],
    ['DEATHS_PER_10', '-1', null],
    ['DEATHS_PER_10', '', null],
  ] as const)('%s "%s" gives %s', (metric, text, expected) => {
    expect(parseTarget(metric, text)).toBe(expected);
  });
});
