import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGoal, saveGoal } from '../src/api.js';

const newGoal = (accountId: string) => ({
  accountId,
  metric: 'SPM' as const,
  heroId: null,
  target: 1400,
  expectedBaseline: 1290,
});

/**
 * One browser, seen from two tabs: they share cookies and locks, and nothing else. The server
 * makes a new owner for each startOwner that arrives without a cookie, like the real one.
 */
function openBrowser() {
  let cookie: string | null = null;
  let owners = 0;
  const goals = new Map<string, { id: string }>();
  const hangs = { next: false };

  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const sent = cookie; // decided when the request leaves
    const { query, variables } = JSON.parse(String(init.body)) as {
      query: string;
      variables: { accountId: string };
    };
    if (query.includes('startOwner')) {
      if (hangs.next) {
        hangs.next = false;
        await new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
        );
      }
      const owner = sent ?? `owner-${++owners}`;
      await new Promise((resolve) => setTimeout(resolve, 10 * owners));
      cookie = owner;
      return Response.json({ data: { startOwner: true } });
    }
    const key = `${sent} ${variables.accountId}`;
    if (query.includes('setGoal(')) {
      goals.set(key, { id: key });
      return Response.json({ data: { setGoal: goals.get(key) } });
    }
    return Response.json({ data: { goal: goals.get(key) ?? null } });
  });

  // The browser's rule: one holder at a time, and the lock is freed when the work ends.
  let queue: Promise<unknown> = Promise.resolve();
  const request = (_name: string, work: () => Promise<unknown>) => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('navigator', { locks: { request } });
  return { goals, hangs };
}

let browser: ReturnType<typeof openBrowser>;
beforeEach(() => void (browser = openBrowser()));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('two tabs saving their first goals at the same moment', () => {
  it('can both still be reached afterwards', async () => {
    const [one, two] = await Promise.all([saveGoal(newGoal('1001')), saveGoal(newGoal('1002'))]);
    expect(browser.goals.size).toBe(2);
    expect(await getGoal('1001')).toEqual(one);
    expect(await getGoal('1002')).toEqual(two);
  });

  it('does not let a request that never finishes hold up the other tab', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 30);
      return controller.signal;
    });
    browser.hangs.next = true;
    const stuck = saveGoal(newGoal('1001')).catch((error: unknown) => error);
    const saved = await saveGoal(newGoal('1002'));
    expect(await getGoal('1002')).toEqual(saved);
    expect(await stuck).toMatchObject({ code: 'SERVER_OFF' });
    expect(timeout).toHaveBeenCalled();
  });
});
