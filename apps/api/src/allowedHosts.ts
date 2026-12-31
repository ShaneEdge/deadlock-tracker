import type { Plugin } from 'graphql-yoga';

/**
 * The addresses people may use to reach this server, without ports. To deploy, set
 * ALLOWED_HOSTS to the real web address (commas between several); it replaces this list.
 */
const DEFAULT_ALLOWED_HOSTS = 'localhost,127.0.0.1';

export function readAllowedHosts(setting = process.env.ALLOWED_HOSTS): ReadonlySet<string> {
  const split = (text: string) =>
    text
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host !== '');
  const hosts = split(setting ?? '');
  return new Set(hosts.length > 0 ? hosts : split(DEFAULT_ALLOWED_HOSTS));
}

export function hasAllowedHost(request: Request, allowed: ReadonlySet<string>): boolean {
  const host = request.headers.get('host') ?? new URL(request.url).host;
  return allowed.has(host.toLowerCase().replace(/:\d+$/, ''));
}

/**
 * A website can point its own address at this computer (DNS rebinding). The browser then
 * believes our server belongs to that site, so the other protections do not apply. The
 * Host header still shows the address the browser used, and a page cannot change it.
 */
export function allowedHostsOnly(allowed: ReadonlySet<string>): Plugin {
  return {
    onRequest({ request, endResponse }) {
      if (!hasAllowedHost(request, allowed)) {
        endResponse(
          new Response('This server does not answer to that address.', {
            status: 403,
            headers: { 'content-type': 'text/plain' },
          }),
        );
      }
    },
  };
}
