import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAllowedHosts } from '../src/allowedHosts.js';
import { createGraphqlApp } from '../src/graphql.js';
import { json, routedFetch, samplePlayers } from './helpers.js';

// A real server, because the Host header is what a browser sends over the network.
const fetch = routedFetch({ profile: json([samplePlayers[0]]) });
const server = createServer(createGraphqlApp({ fetch }));
beforeAll(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)));
afterAll(() => server.close());

/** Sends what a browser would send after an address was pointed at this computer. */
function askAs(host: string, path = '/graphql', method = 'POST') {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const outgoing = request(
      {
        host: '127.0.0.1',
        port: (server.address() as AddressInfo).port,
        path,
        method,
        headers: { host, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
      },
      (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
      },
    );
    outgoing.on('error', reject);
    outgoing.end(method === 'POST' ? '{"query":"{ player(accountId: \\"1001\\") { name } }"}' : undefined);
  });
}

describe('allowed addresses', () => {
  it.each(['evil.example:4000', 'evil.example', 'localhost.evil.example:4000', '127.0.0.1.evil.example'])(
    'refuses requests addressed to %s without calling the API',
    async (host) => {
      fetch.mockClear();
      expect((await askAs(host)).status).toBe(403);
      expect((await askAs(host, `/avatars/${'a'.repeat(40)}.jpg`, 'GET')).status).toBe(403);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(['localhost:4000', '127.0.0.1:4000', 'LOCALHOST:5173'])('answers %s', async (host) => {
    const { status, body } = await askAs(host);
    expect(status).toBe(200);
    expect(body).toContain('Night Owl');
  });
});

describe('the ALLOWED_HOSTS setting', () => {
  it.each([undefined, '', ' , '])('allows only this computer when it is %o', (setting) => {
    expect([...readAllowedHosts(setting)]).toEqual(['localhost', '127.0.0.1']);
  });

  it('replaces the defaults when set', async () => {
    const hosts = readAllowedHosts(' Tracker.example.com, www.example.com ');
    expect([...hosts]).toEqual(['tracker.example.com', 'www.example.com']);
    const app = createGraphqlApp({ fetch }, hosts);
    const ask = (address: string) => app.fetch(`${address}/graphql`, { headers: { accept: 'text/html' } });
    expect((await ask('https://tracker.example.com')).status).toBe(200);
    expect((await ask('http://localhost:4000')).status).toBe(403);
  });
});
