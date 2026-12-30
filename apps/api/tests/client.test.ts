import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { fetchMatchHistory } from '../src/deadlock/client.js';
import { fakeFetch, sample } from './helpers.js';

const first = sample[0]!;

describe('fetchMatchHistory — good responses', () => {
  it('accepts the saved sample', async () => {
    const result = await fetchMatchHistory(1001, { fetch: fakeFetch(sample) });
    expect(result.matches).toHaveLength(sample.length);
    expect(result).toMatchObject({ skippedInvalid: 0, stale: false });
  });

  it('ignores fields it does not know about', async () => {
    const result = await fetchMatchHistory(1001, {
      fetch: fakeFetch([{ ...first, brand_new_field: 'hello' }]),
    });
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).not.toHaveProperty('brand_new_field');
  });

  it('treats a missing abandoned_time_s as null', async () => {
    // JSON leaves out undefined values, so the field is missing from the response.
    const row = { ...first, abandoned_time_s: undefined };
    const result = await fetchMatchHistory(1001, { fetch: fakeFetch([row]) });
    expect(result.matches[0]?.abandoned_time_s).toBeNull();
  });

  it('calls the right URL once, without force_refetch', async () => {
    const fetch = fakeFetch(sample);
    await fetchMatchHistory(1001, { fetch });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      'https://api.deadlock-api.com/v1/players/1001/match-history',
    );
  });
});

describe('fetchMatchHistory — rate limits', () => {
  it('uses the stored matches in a 429 and marks them stale', async () => {
    const result = await fetchMatchHistory(1001, { fetch: fakeFetch(sample, { status: 429 }) });
    expect(result.stale).toBe(true);
    expect(result.matches).toHaveLength(sample.length);
  });

  it('reports the wait time and does not retry', async () => {
    const fetch = fakeFetch({ error: 'slow down' }, { status: 429, headers: { 'retry-after': '30' } });
    await expect(fetchMatchHistory(1001, { fetch })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSeconds: 30,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an error object', { error: 'slow down' }],
    ['an empty list', []],
  ])('is RATE_LIMITED when a 429 holds %s and no wait time', async (_name, body) => {
    await expect(
      fetchMatchHistory(1001, { fetch: fakeFetch(body, { status: 429 }) }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: null });
  });
});

describe('fetchMatchHistory — no usable answer', () => {
  // These use real fetch against a throwaway server on this computer.
  it.each([
    ['nothing arrives', false],
    ['the answer stops partway through', true],
  ])('times out when %s', async (_name, sendPartialBody) => {
    const server = createServer((_req, res) => {
      if (sendPartialBody) res.write('[{"match_id":');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await expect(
        fetchMatchHistory(1001, {
          fetch: (_url, init) => fetch(`http://127.0.0.1:${port}`, init),
          timeoutMs: 200,
        }),
      ).rejects.toMatchObject({ code: 'UPSTREAM_TIMEOUT' });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('reports a network failure', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(fetchMatchHistory(1001, { fetch })).rejects.toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
    });
  });

  it('reports a server error', async () => {
    await expect(
      fetchMatchHistory(1001, { fetch: fakeFetch('oops', { status: 500 }) }),
    ).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
  });
});

describe('fetchMatchHistory — bad data', () => {
  it.each([
    ['HTML', '<html>Down for maintenance</html>'],
    ['an object instead of a list', { matches: [] }],
    ['only invalid matches', [{ match_id: 'x' }, null]],
    ['start_time in milliseconds', [{ ...first, start_time: (first.start_time as number) * 1000 }]],
  ])('rejects %s', async (_name, body) => {
    await expect(fetchMatchHistory(1001, { fetch: fakeFetch(body) })).rejects.toMatchObject({
      code: 'UPSTREAM_BAD_DATA',
    });
  });

  it('keeps good matches and counts the bad one', async () => {
    const result = await fetchMatchHistory(1001, {
      fetch: fakeFetch([...sample, { ...first, net_worth: 'lots' }]),
    });
    expect(result.matches).toHaveLength(sample.length);
    expect(result.skippedInvalid).toBe(1);
  });

  // GraphQL Int fields are 32-bit; one larger value used to fail the whole query.
  it.each([
    ['hero_id', 2 ** 31],
    ['match_duration_s', 2 ** 31],
    ['net_worth', 4_294_967_295],
    ['player_deaths', 2 ** 31],
    ['game_mode', 2 ** 31],
    ['game_mode', -(2 ** 31) - 1],
    ['match_mode', 2 ** 31],
    ['match_mode', -(2 ** 31) - 1],
  ])('skips only the match whose %s is too big for GraphQL (%i)', async (field, value) => {
    const result = await fetchMatchHistory(1001, {
      fetch: fakeFetch([...sample, { ...first, [field]: value }]),
    });
    expect(result.matches).toHaveLength(sample.length);
    expect(result.skippedInvalid).toBe(1);
  });
});
