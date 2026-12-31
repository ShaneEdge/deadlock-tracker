import type { Plugin } from 'graphql-yoga';
import type { ClientOptions } from './deadlock/client.js';

const STEAM_AVATARS = 'https://avatars.steamstatic.com';
const STEAM_AVATAR_URL = /^https:\/\/avatars\.steamstatic\.com\/([0-9a-f]{40})_medium\.jpg$/;
const OUR_PATH = /^\/avatars\/([0-9a-f]{40})\.jpg$/;
const MAX_BYTES = 200_000; // real ones are a few KB
const TIMEOUT_MS = 5_000;

/** Turns Steam's avatar address into one on this server. */
export function avatarPath(steamUrl: string | null): string | null {
  const code = STEAM_AVATAR_URL.exec(steamUrl ?? '')?.[1];
  return code === undefined ? null : `/avatars/${code}.jpg`;
}

/**
 * Serves Steam avatars from this server, so the browser never contacts anyone else.
 * Only the 40-character image code comes from the request, so this cannot be used to
 * fetch any other address.
 */
export function avatars(options: ClientOptions): Plugin {
  return {
    async onRequest({ request, url, endResponse }) {
      if (url.pathname.startsWith('/avatars/')) {
        endResponse(await serveAvatar(request, url.pathname, options));
      }
    },
  };
}

async function serveAvatar(
  request: Request,
  path: string,
  { fetch: fetchFn = fetch, timeoutMs = TIMEOUT_MS }: ClientOptions,
): Promise<Response> {
  if (request.method !== 'GET') return plain(405, 'Use GET.');
  // Browsers add this header themselves; a page cannot fake it.
  const from = request.headers.get('sec-fetch-site');
  if (from === 'cross-site' || from === 'same-site') return plain(403, 'Not for other websites.');
  const code = OUR_PATH.exec(path)?.[1];
  if (code === undefined) return plain(404, 'No such avatar.');

  try {
    const response = await fetchFn(`${STEAM_AVATARS}/${code}_medium.jpg`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    const image = response.ok && type === 'image/jpeg' ? await readUpTo(response, MAX_BYTES) : null;
    if (image === null) {
      await response.body?.cancel();
      return plain(502, 'Avatar unavailable.');
    }
    return new Response(image, {
      headers: {
        'content-type': 'image/jpeg',
        'x-content-type-options': 'nosniff',
        'cross-origin-resource-policy': 'same-origin',
        // A changed avatar gets a new code, so a saved copy never goes out of date.
        'cache-control': 'private, max-age=86400, immutable',
      },
    });
  } catch {
    return plain(502, 'Avatar unavailable.');
  }
}

/** Returns null, without reading the rest, once the body passes the limit. */
async function readUpTo(response: Response, maxBytes: number): Promise<Blob | null> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) return null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks);
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

function plain(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
  });
}
