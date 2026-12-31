import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../src/db/database.js';
import type { Database } from '../src/db/database.js';
import { createGoalStore } from '../src/db/goalStore.js';
import { createMidGameStore } from '../src/db/midGameStore.js';
import { createStore } from '../src/db/store.js';
import { createGoals } from '../src/goals.js';
import { createGraphqlApp } from '../src/graphql.js';
import { createMidGame } from '../src/midGame.js';
import { createMatchSync } from '../src/syncMatches.js';
import { json, routedFetch, sampleHeroes } from './helpers.js';
import { createTestDatabase, TEST_SERVER } from './testDatabase.js';

const PLAYER = 1001;
const HOUR = 3600;
const now = () => Math.floor(Date.now() / 1000);

let test: Awaited<ReturnType<typeof createTestDatabase>>;
let app: ReturnType<typeof createApp>['app'];
let apiFetch: ReturnType<typeof createApp>['fetch'];

function createApp(db: Database) {
  const store = createStore(db);
  const fetch = routedFetch({ heroes: json(sampleHeroes), history: json([]) });
  const getHistory = createMatchSync(store, { fetch });
  const goals = createGoals(createGoalStore(db), getHistory);
  const getMidGame = createMidGame(createMidGameStore(db), getHistory, { fetch });
  return { app: createGraphqlApp({ getHistory, getMidGame, profiles: store, goals }, { fetch }), fetch };
}

beforeAll(async () => {
  test = await createTestDatabase();
  ({ app, fetch: apiFetch } = createApp(test.db));
});
afterAll(() => test.drop());

let nextMatchId = 1;
beforeEach(async () => {
  apiFetch.mockClear();
  nextMatchId = 1;
  await test.db.query('TRUNCATE players, matches, goals, mid_game');
  // Already up to date, so nothing here asks the Deadlock API for matches.
  await test.db.query(
    `INSERT INTO players (account_id, last_synced_at, next_sync_at)
     VALUES ($1, now(), now() + interval '1 hour')`,
    [PLAYER],
  );
});

interface MatchChanges {
  hero?: number;
  spm?: number;
  deaths?: number;
  startS?: number;
  durationS?: number;
  gameMode?: number;
  abandonedS?: number;
}

/** Saves a 30-minute counted match. `startS` is in Unix seconds. */
async function play(changes: MatchChanges = {}) {
  const { hero = 1, spm = 1200, deaths = 6, durationS = 1800, gameMode = 1, abandonedS = 0 } = changes;
  const id = nextMatchId++;
  await test.db.query(
    `INSERT INTO matches (account_id, match_id, hero_id, start_time_s, duration_s, net_worth,
       deaths, outcome, game_mode, match_mode, abandoned_time_s)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, 1, $9)`,
    [
      PLAYER, id, hero, changes.startS ?? now() - 100 * HOUR + id * 60,
      durationS, Math.round((spm * durationS) / 60), deaths, gameMode, abandonedS,
    ],
  );
}
async function playMany(count: number, changes: MatchChanges = {}) {
  for (let i = 0; i < count; i++) await play(changes);
}
/** Matches after the goal. Starting in the future saves waiting for the clock. */
async function playAfter(count: number, changes: MatchChanges = {}) {
  for (let i = 0; i < count; i++) await play({ startS: now() + HOUR + nextMatchId * 60, ...changes });
}

interface Answer {
  data?: Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
}

/** A browser with its own cookies. With `keepsCookies: false` it drops them, as some do. */
function browser({ keepsCookies = true, cookie = '', use = () => app } = {}) {
  const self = {
    cookie,
    setCookies: [] as string[],
    text: '',
    async send(init: RequestInit) {
      const headers = new Headers(init.headers);
      if (self.cookie) headers.set('cookie', self.cookie);
      const response = await use().fetch('http://localhost/graphql', { ...init, headers });
      self.setCookies = response.headers.getSetCookie();
      const [first] = self.setCookies;
      if (first && keepsCookies) self.cookie = first.split(';')[0]!;
      self.text = await response.clone().text();
      return response;
    },
    async ask(query: string, variables: Record<string, unknown> = {}, headers = {}): Promise<Answer> {
      const response = await self.send({
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ query, variables }),
      });
      return (await response.json()) as Answer;
    },
    async start() {
      const { data } = await self.ask(`{ goalStart(accountId: "${PLAYER}") {
        matchesNeeded suggestedHeroId
        options { heroId heroName countedMatches matchesUsed spm deathsPer10 firstMatchAt lastMatchAt }
      } }`);
      return data?.goalStart;
    },
    /** Presses Save, as the page does: look at the start, get the cookie, then send the goal. */
    async save(changes: Record<string, unknown> = {}) {
      const start = await self.start();
      const heroId = changes.heroId ?? null;
      const option = start.options.find((o: { heroId: number | null }) => o.heroId === heroId);
      const metric = changes.metric ?? 'SPM';
      await self.ask('mutation { startOwner }');
      return self.ask(SET_GOAL, {
        accountId: String(PLAYER),
        metric,
        heroId,
        target: 1400,
        expectedBaseline: (metric === 'SPM' ? option?.spm : option?.deathsPer10) ?? 0,
        ...changes,
      });
    },
    async goal() {
      const { data, errors } = await self.ask(`{ goal(accountId: "${PLAYER}") { ${FIELDS} } }`);
      expect(errors).toBeUndefined();
      return data?.goal;
    },
    end: (goalId: string) =>
      self.ask(
        `mutation ($goalId: ID!) { endGoal(accountId: "${PLAYER}", goalId: $goalId) { ${FIELDS} } }`,
        { goalId },
      ),
  };
  return self;
}

const FIELDS = `id metric heroId heroName target baseline createdAt status newMatches matchesNeeded
  matchesToMeet current progressPercent comparedToStart atTarget metAt`;
const SET_GOAL = `mutation ($accountId: ID!, $metric: Metric!, $heroId: Int, $target: Float!, $expectedBaseline: Float!) {
  setGoal(accountId: $accountId, metric: $metric, heroId: $heroId, target: $target, expectedBaseline: $expectedBaseline) { ${FIELDS} }
}`;

const code = (answer: Answer) => answer.errors?.[0]?.extensions?.code;
const goalRows = () => test.db.query('SELECT * FROM goals ORDER BY created_at');

describe('the starting average', () => {
  it('uses the latest 20 counted matches, for all heroes and for each hero', async () => {
    await playMany(5, { spm: 5000, hero: 2 });
    await playMany(20, { spm: 1200, deaths: 3 });
    await play({ spm: 9000, gameMode: 4 });
    await play({ spm: 9000, durationS: 599 });
    await play({ spm: 9000, abandonedS: 60 });
    const start = await browser().start();
    expect(start.options.map((o: Record<string, unknown>) => [o.heroId, o.countedMatches, o.matchesUsed])).toEqual([
      [null, 25, 20],
      [1, 20, 20],
      [2, 5, 5],
    ]);
    expect(start.options[0].spm).toBeCloseTo(1200, 6);
    expect(start.options[0].deathsPer10).toBeCloseTo(1, 6);
    expect(start.options[2].spm).toBeCloseTo(5000, 6);
    expect(start.suggestedHeroId).toBe(1);
  });

  it('gives no average below 5 matches', async () => {
    await playMany(4);
    const start = await browser().start();
    expect(start.options[0]).toMatchObject({ countedMatches: 4, spm: null, deathsPer10: null, firstMatchAt: null });
    expect(start).toMatchObject({ matchesNeeded: 5, suggestedHeroId: null });
  });

  it('is saved as shown, and never changes afterwards', async () => {
    await playMany(20, { spm: 1290.4 });
    const me = browser();
    const shown = (await me.start()).options[0].spm;
    expect(shown).toBeCloseTo(1290.4, 1);
    expect((await me.save()).data?.setGoal.baseline).toBe(shown);

    await playAfter(4, { spm: 2000 });
    await test.db.query('UPDATE matches SET net_worth = 1 WHERE start_time_s < $1', [now()]);
    expect((await me.goal()).baseline).toBe(shown);
  });
});

describe('saving a goal', () => {
  it('refuses 4 counted matches and accepts 5', async () => {
    await playMany(4);
    expect(code(await browser().save())).toBe('NOT_ENOUGH_MATCHES');
    await play();
    expect(code(await browser().save())).toBeUndefined();
  });

  it('counts only the chosen hero toward the 5', async () => {
    await playMany(20, { hero: 1 });
    await playMany(4, { hero: 2 });
    expect(code(await browser().save({ heroId: 2 }))).toBe('NOT_ENOUGH_MATCHES');
    await play({ hero: 2 });
    expect((await browser().save({ heroId: 2 })).data?.setGoal.heroId).toBe(2);
  });

  it.each([
    ['SPM', 1200, 'TARGET_NOT_BETTER'],
    ['SPM', 1100, 'TARGET_NOT_BETTER'],
    ['SPM', 1201, undefined],
    ['DEATHS_PER_10', 2, 'TARGET_NOT_BETTER'],
    ['DEATHS_PER_10', 2.5, 'TARGET_NOT_BETTER'],
    ['DEATHS_PER_10', 1.99, undefined],
    ['SPM', 1400.5, 'BAD_USER_INPUT'],
    ['SPM', 10_001, 'BAD_USER_INPUT'],
    ['SPM', -1, 'BAD_USER_INPUT'],
    ['DEATHS_PER_10', 1.005, 'BAD_USER_INPUT'],
    ['DEATHS_PER_10', -0.1, 'BAD_USER_INPUT'],
  ])('with %s and target %d gives %s', async (metric, target, expected) => {
    await playMany(20, { spm: 1200, deaths: 6 });
    expect(code(await browser().save({ metric, target }))).toBe(expected);
    expect(await goalRows()).toHaveLength(expected ? 0 : 1);
  });

  it('saves nothing if the average changed since it was shown, and gives the new one', async () => {
    await playMany(20);
    const answer = await browser().save({ expectedBaseline: 1190 });
    expect(code(answer)).toBe('START_CHANGED');
    expect(answer.errors?.[0]?.extensions?.baseline).toBeCloseTo(1200, 6);
    expect(await goalRows()).toEqual([]);
  });

  it('keeps only one when two tabs save together', async () => {
    await playMany(20);
    const me = browser();
    await me.ask('mutation { startOwner }');
    const [one, two] = [browser({ cookie: me.cookie }), browser({ cookie: me.cookie })];
    const codes = (await Promise.all([one.save(), two.save()])).map(code);
    expect(codes.sort()).toEqual(['GOAL_ALREADY_SET', undefined]);
    expect(await goalRows()).toHaveLength(1);
  });

  it('can be ended and followed by another', async () => {
    await playMany(20);
    const me = browser();
    const first = (await me.save()).data?.setGoal;
    expect(code(await me.save({ target: 1500 }))).toBe('GOAL_ALREADY_SET');
    expect(await me.end(first.id)).toEqual({ data: { endGoal: null } });
    expect(await me.goal()).toBeNull();
    expect((await me.save({ target: 1500 })).data?.setGoal.target).toBe(1500);
    expect((await goalRows()).map((row) => row.status)).toEqual(['ended', 'active']);
  });
});

describe('progress', () => {
  it('waits for 4 new matches, then shows the average', async () => {
    await playMany(20);
    const me = browser();
    await me.save();
    await playAfter(3, { spm: 1300 });
    expect(await me.goal()).toMatchObject({ newMatches: 3, matchesNeeded: 4, current: null, progressPercent: null });
    await playAfter(1, { spm: 1300 });
    const goal = await me.goal();
    expect(goal).toMatchObject({ newMatches: 4, comparedToStart: 'BETTER', atTarget: false, status: 'ACTIVE' });
    expect(goal.current).toBeCloseTo(1300, 6);
    expect(goal.progressPercent).toBeCloseTo(50, 6);
  });

  it('ignores excluded matches, other heroes, and matches started before saving', async () => {
    await playMany(20);
    const me = browser();
    await me.save({ heroId: 1 });
    await playAfter(4, { spm: 1300 });
    await playAfter(1, { hero: 2, spm: 9000 });
    await playAfter(1, { gameMode: 4, spm: 9000 });
    await playAfter(1, { durationS: 599, spm: 9000 });
    await play({ startS: now() - 60, spm: 9000 }); // was being played when the goal was saved
    const goal = await me.goal();
    expect(goal.newMatches).toBe(4);
    expect(goal.current).toBeCloseTo(1300, 6);
  });

  it('says when things got worse', async () => {
    await playMany(20);
    const me = browser();
    await me.save();
    await playAfter(4, { spm: 1100 });
    expect(await me.goal()).toMatchObject({ comparedToStart: 'WORSE', progressPercent: 0 });
  });

  it('is at the target, but not met, after 9 matches', async () => {
    await playMany(20);
    const me = browser();
    await me.save();
    await playAfter(9, { spm: 1500 });
    expect(await me.goal()).toMatchObject({ status: 'ACTIVE', atTarget: true, progressPercent: 100, matchesToMeet: 10 });
  });

  it('stays met whatever happens next, even if nobody looked in time', async () => {
    await playMany(20);
    const me = browser();
    await me.save();
    await playAfter(10, { spm: 1500 });
    await playAfter(5, { spm: 100 }); // nobody opened the page before these
    const met = await me.goal();
    expect(met).toMatchObject({ status: 'MET', progressPercent: 100, metAt: expect.any(String) });
    expect(met.current).toBeCloseTo(1500, 6);

    await test.db.query('UPDATE matches SET net_worth = 1');
    expect(await me.goal()).toEqual(met);
  });

  it('gives a met goal back instead of ending it, and allows a new one', async () => {
    await playMany(20);
    const me = browser();
    const { id } = (await me.save()).data?.setGoal;
    await playAfter(10, { spm: 1500 });
    expect((await me.end(id)).data?.endGoal.status).toBe('MET');
    const next = (await me.save({ target: 1600 })).data?.setGoal;
    expect(next.status).toBe('ACTIVE');
    await me.end(next.id);
    expect(await me.goal()).toBeNull(); // the old met goal does not come back
  });
});

describe('who can see and change a goal', () => {
  const FORGED = `__Host-owner=${'A'.repeat(43)}`;

  it.each([
    ['another browser', FORGED],
    ['a browser without cookies', ''],
    ['a damaged cookie', '__Host-owner=nonsense'],
    ["a cookie holding the database's owner_id", 'owner_id'],
  ])('%s cannot see or end mine, even with its ID', async (_name, cookie) => {
    await playMany(20);
    const me = browser();
    const mine = (await me.save()).data?.setGoal;
    const [row] = await goalRows();
    const other = browser({ cookie: cookie === 'owner_id' ? `__Host-owner=${row?.owner_id}` : cookie });
    expect(await other.goal()).toBeNull();
    expect(code(await other.end(mine.id))).toBe('GOAL_NOT_FOUND');
    expect(await me.goal()).toEqual(mine);
    expect(await goalRows()).toEqual([row]);
  });

  it('lets another browser set its own goal for the same player', async () => {
    await playMany(20);
    const [me, other] = [browser(), browser()];
    const mine = (await me.save()).data?.setGoal;
    const theirs = (await other.save({ target: 1900 })).data?.setGoal;
    await other.end(theirs.id);
    expect(await me.goal()).toEqual(mine);
  });

  it('saves nothing when the browser does not keep the cookie', async () => {
    await playMany(20);
    expect(code(await browser({ keepsCookies: false }).save())).toBe('COOKIE_NOT_KEPT');
    expect(await goalRows()).toEqual([]);
  });

  it('refuses requests sent by other websites and other local apps', async () => {
    await playMany(20);
    const me = browser();
    const mine = (await me.save()).data?.setGoal;
    const query = `mutation { endGoal(accountId: "${PLAYER}", goalId: "${mine.id}") { id } }`;
    const body = JSON.stringify({ query });
    const attempts: Array<[number, RequestInit]> = [
      [405, {}],
      [415, { method: 'POST', body }],
      [415, { method: 'POST', body: new URLSearchParams({ query }) }],
      ...['cross-site', 'same-site'].map((from): [number, RequestInit] => [
        403,
        { method: 'POST', body, headers: { 'content-type': 'application/json', 'sec-fetch-site': from } },
      ]),
      [403, { method: 'POST', body, headers: { 'content-type': 'application/json', host: 'evil.example' } }],
    ];
    for (const [status, init] of attempts) expect((await me.send(init)).status).toBe(status);
    expect(await me.goal()).toEqual(mine);
    // The same request from our own page works, so the refusals above mean something.
    expect(await me.ask(query, {}, { 'sec-fetch-site': 'same-origin' })).toEqual({ data: { endGoal: null } });
  });
});

describe('the cookie', () => {
  it('has every protection, and is only sent when a goal is about to be saved', async () => {
    await playMany(20);
    const me = browser();
    await me.start();
    expect(me.setCookies).toEqual([]);
    await me.goal();
    expect(me.setCookies).toEqual([]);
    await me.ask('mutation { startOwner }');
    expect(me.setCookies).toEqual([
      expect.stringMatching(
        /^__Host-owner=[\w-]{43}; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict$/,
      ),
    ]);
  });

  it('stays the same and is renewed when the goal is viewed, and never appears elsewhere', async () => {
    await playMany(20);
    const me = browser();
    await me.save();
    const { cookie, text } = me;
    const secret = cookie.split('=')[1]!;
    await me.goal();
    expect(me.setCookies[0]).toContain(cookie);
    const [row] = await goalRows();
    expect(JSON.stringify(row)).not.toContain(secret);
    for (const answer of [text, me.text]) {
      expect(answer).not.toContain(secret);
      expect(answer).not.toContain(row?.owner_id);
    }
    await me.ask('mutation { startOwner }');
    expect(me.cookie).toBe(cookie);
  });
});

describe('requests to the Deadlock API', () => {
  it('asks for no matches before the player may be refreshed again', async () => {
    await playMany(20);
    const me = browser();
    await me.save();
    await me.goal();
    expect(apiFetch.mock.calls.filter(([url]) => String(url).includes('match-history'))).toEqual([]);
  });

  it.each(['goal', 'goalStart'])('refuses %s twice in one query', async (field) => {
    const inner = field === 'goal' ? 'id' : 'matchesNeeded';
    const answer = await browser().ask(
      `{ a: ${field}(accountId: "1") { ${inner} } b: ${field}(accountId: "2") { ${inner} } }`,
    );
    expect(answer.errors?.[0]?.message).toBe(`Ask for ${field} only once per query.`);
  });
});

it('says when the database is off, without details or a call to the Deadlock API', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const db = createDatabase({ ...TEST_SERVER, port });
  const off = createApp(db);
  const me = browser({ cookie: `__Host-owner=${'A'.repeat(43)}`, use: () => off.app });
  const answers = [
    await me.ask(`{ goalStart(accountId: "${PLAYER}") { matchesNeeded } }`),
    await me.ask(`{ goal(accountId: "${PLAYER}") { id } }`),
    await me.ask(SET_GOAL, { accountId: '1001', metric: 'SPM', target: 1400, expectedBaseline: 1200 }),
  ];
  expect(answers.map(code)).toEqual(Array(3).fill('DATABASE_UNAVAILABLE'));
  expect(JSON.stringify(answers)).not.toMatch(new RegExp(`127\\.0|${port}|ECONN`));
  expect(off.fetch).not.toHaveBeenCalled();
  await db.close();
  warn.mockRestore();
});

it('adds the goals table to a database that already has matches, and keeps them', async () => {
  const old = await createTestDatabase();
  try {
    await old.db.query('INSERT INTO players (account_id) VALUES (1)');
    await old.db.query('INSERT INTO matches VALUES (1, 5, 1, 1, 1, 1, 1, 1, 1, 1, 0)');
    // Back to how milestone 4 left it.
    await old.db.query('DROP TABLE goals, mid_game');
    await old.db.query('ALTER TABLE players DROP next_mid_game_at, DROP mid_game_problem');
    await old.db.query('DELETE FROM schema_migrations WHERE version >= 2');
    const upgraded = createDatabase(old.settings);
    expect(await upgraded.query('SELECT * FROM goals')).toEqual([]);
    expect(await upgraded.query('SELECT match_id FROM matches')).toEqual([{ match_id: '5' }]);
    await upgraded.close();
  } finally {
    await old.drop();
  }
});
