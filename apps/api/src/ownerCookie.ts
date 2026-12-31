import { createHash, randomBytes } from 'node:crypto';

/**
 * Goals belong to whoever holds this cookie; there are no accounts. The `__Host-` prefix makes
 * the browser insist on Secure and Path=/, and stops a neighbouring subdomain from setting it.
 */
const COOKIE_NAME = '__Host-owner';
const SECRET = /^[A-Za-z0-9_-]{43}$/; // 256 bits as base64url
const MAX_AGE_S = 400 * 24 * 60 * 60; // the longest browsers allow

export function newOwnerSecret(): string {
  return randomBytes(32).toString('base64url');
}

/** Null when there is no cookie, or it is not one we could have made. */
export function readOwnerSecret(request: Request): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [name, value = ''] = part.trim().split('=');
    if (name === COOKIE_NAME) return SECRET.test(value) ? value : null;
  }
  return null;
}

/** What the database stores. It cannot be turned back into the cookie. */
export function ownerIdOf(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/** HttpOnly: page scripts cannot read it. SameSite=Strict: other websites cannot send it. */
export function cookieForOwner(secret: string): string {
  return `${COOKIE_NAME}=${secret}; Path=/; Max-Age=${MAX_AGE_S}; HttpOnly; Secure; SameSite=Strict`;
}
