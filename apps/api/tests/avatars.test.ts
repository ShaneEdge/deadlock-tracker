import { describe, expect, it, vi } from 'vitest';
import { createGraphqlApp } from '../src/graphql.js';

const CODE = 'a'.repeat(40);

function imageFetch(body: BodyInit = 'jpeg bytes', init: ResponseInit = {}) {
  return vi.fn<typeof fetch>(
    async () => new Response(body, { headers: { 'content-type': 'image/jpeg' }, ...init }),
  );
}

const get = (fetch: typeof globalThis.fetch, path: string, init: RequestInit = {}) =>
  createGraphqlApp({ fetch }).fetch(`http://localhost${path}`, init);

describe('avatars', () => {
  it.each([undefined, 'same-origin', 'none'])('serves an image (Sec-Fetch-Site: %s)', async (site) => {
    const fetch = imageFetch();
    const response = await get(fetch, `/avatars/${CODE}.jpg`, {
      headers: site ? { 'sec-fetch-site': site } : {},
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(await response.text()).toBe('jpeg bytes');
    expect(fetch.mock.calls[0]?.[0]).toBe(`https://avatars.steamstatic.com/${CODE}_medium.jpg`);
    expect(fetch.mock.calls[0]?.[1]?.redirect).toBe('error');
  });

  it.each(['cross-site', 'same-site'])('refuses other websites (%s)', async (site) => {
    const fetch = imageFetch();
    const response = await get(fetch, `/avatars/${CODE}.jpg`, { headers: { 'sec-fetch-site': site } });
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['a short code', '/avatars/abc.jpg'],
    ['letters that are not in the code alphabet', `/avatars/${'z'.repeat(40)}.jpg`],
    ['another file type', `/avatars/${CODE}.svg`],
    ['extra path parts', `/avatars/${CODE}/x.jpg`],
    ['an encoded path trick', `/avatars/..%2f${CODE}.jpg`],
    ['another address', '/avatars/https%3A%2F%2Fexample.com%2Fa.jpg'],
  ])('refuses %s without fetching anything', async (_name, path) => {
    const fetch = imageFetch();
    expect((await get(fetch, path)).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses POST', async () => {
    const fetch = imageFetch();
    expect((await get(fetch, `/avatars/${CODE}.jpg`, { method: 'POST' })).status).toBe(405);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['is not an image', imageFetch('<html>', { headers: { 'content-type': 'text/html' } })],
    ['is an SVG, which could hold a script', imageFetch('<svg>', { headers: { 'content-type': 'image/svg+xml' } })],
    ['is missing', imageFetch('', { status: 404 })],
    ['is too big', imageFetch('x'.repeat(200_001))],
    ['cannot be reached', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('failed'))],
  ])('fails cleanly when the avatar %s', async (_name, fetch) => {
    const response = await get(fetch, `/avatars/${CODE}.jpg`);
    expect(response.status).toBe(502);
    expect(response.headers.get('content-type')).toBe('text/plain');
  });
});
