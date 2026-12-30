import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DateTime, Duration } from 'luxon';
import jsonwebtoken from 'jsonwebtoken';
import type { CacheProvider } from '@maroonedsoftware/cache';
import { Logger } from '@maroonedsoftware/logger';
import { AuthenticationSessionService, AuthenticationSessionServiceOptions } from '../../src/authentication.session.service.js';
import { JwtProvider } from '../../src/providers/jwt.provider.js';
import type { AuthenticationSessionFactor } from '../../src/types.js';
import { generateKeyPairSync } from 'node:crypto';

/**
 * A session's expiry is fixed when it is created. Re-verifying a factor (a
 * step-up: `rotateSession`, then `updateSession` on the rotated session) must
 * not push it out, or a session can be kept alive indefinitely.
 */

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const SESSION_LIFETIME = Duration.fromObject({ days: 30 });

/** Map-backed cache that records the TTL each session key was last written with. */
const makeCache = () => {
  const store = new Map<string, string>();
  const ttls = new Map<string, Duration | undefined>();
  const sets = new Map<string, Set<string>>();
  return {
    ttls,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, ttl: Duration) => void (store.set(key, value), ttls.set(key, ttl))),
    add: vi.fn(async (key: string, value: string) => (store.has(key) ? false : (store.set(key, value), true))),
    update: vi.fn(async (key: string, value: string, ttl?: Duration) => void (store.set(key, value), ttls.set(key, ttl))),
    delete: vi.fn(async (key: string) => (store.delete(key) ? key : null)),
    setAdd: vi.fn(async (key: string, member: string) => {
      const set = sets.get(key) ?? new Set<string>();
      sets.set(key, set);
      return set.has(member) ? false : (set.add(member), true);
    }),
    setRemove: vi.fn(async (key: string, member: string) => sets.get(key)?.delete(member) ?? false),
    setMembers: vi.fn(async (key: string) => [...(sets.get(key) ?? [])]),
    take: vi.fn(async (key: string) => {
      const value = store.get(key) ?? null;
      store.delete(key);
      return value;
    }),
  } as unknown as CacheProvider & { ttls: Map<string, Duration | undefined> };
};

const makeLogger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() }) as unknown as Logger;

const factor = (methodId = 'pw-1'): AuthenticationSessionFactor => ({
  issuedAt: DateTime.utc(),
  authenticatedAt: DateTime.utc(),
  method: methodId === 'pw-1' ? 'password' : 'authenticator',
  methodId,
  kind: methodId === 'pw-1' ? 'knowledge' : 'possession',
});

let cache: ReturnType<typeof makeCache>;
let service: AuthenticationSessionService;

const advance = (duration: Duration) => vi.setSystemTime(DateTime.utc().plus(duration).toJSDate());
const ttlOf = (sessionToken: string) => cache.ttls.get(`auth_session_${sessionToken}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(DateTime.fromISO('2026-11-01T00:00:00Z').toJSDate());
  cache = makeCache();
  service = new AuthenticationSessionService(
    new AuthenticationSessionServiceOptions('issuer', 'console', SESSION_LIFETIME, SESSION_LIFETIME),
    cache,
    new JwtProvider(makeLogger(), privateKey),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a session keeps its absolute expiry', () => {
  it('leaves one day, not thirty, after a step-up 29 days in', async () => {
    const created = await service.createSession('user-1', {}, factor());
    const originalExpiry = created.expiresAt;

    advance(Duration.fromObject({ days: 29 }));

    const rotated = await service.rotateSession(created.sessionToken, { mfa: true });
    const updated = await service.updateSession(rotated.session.sessionToken, 'user-1', undefined, undefined, factor('totp-1'));

    expect(rotated.session.expiresAt.toUnixInteger()).toBe(originalExpiry.toUnixInteger());
    expect(updated.expiresAt.toUnixInteger()).toBe(originalExpiry.toUnixInteger());
    expect(updated.expiresAt.diff(DateTime.utc()).as('days')).toBe(1);

    const stored = await service.getSession(rotated.session.sessionToken);
    expect(stored?.expiresAt.toUnixInteger()).toBe(originalExpiry.toUnixInteger());
    expect(ttlOf(rotated.session.sessionToken)?.as('days')).toBe(1);
  });

  it('cannot be stretched by repeated step-ups', async () => {
    const created = await service.createSession('user-1', {}, factor());
    let sessionToken = created.sessionToken;

    advance(Duration.fromObject({ days: 10 }));
    sessionToken = (await service.rotateSession(sessionToken)).session.sessionToken;
    advance(Duration.fromObject({ days: 10 }));
    sessionToken = (await service.rotateSession(sessionToken)).session.sessionToken;
    await service.updateSession(sessionToken, 'user-1', undefined, undefined, factor('totp-1'));
    advance(Duration.fromObject({ days: 10 }));

    // 30 days after creation: the session has reached the end it was created with.
    await expect(service.rotateSession(sessionToken)).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.updateSession(sessionToken, 'user-1')).rejects.toMatchObject({ statusCode: 401 });
  });

  it('keeps the expiry through createOrUpdateSession on a live session', async () => {
    const created = await service.createSession('user-1', {}, factor());
    advance(Duration.fromObject({ days: 20 }));

    const updated = await service.createOrUpdateSession(created.sessionToken, 'user-1', {}, factor('totp-1'));

    expect(updated.sessionToken).toBe(created.sessionToken);
    expect(updated.expiresAt.toUnixInteger()).toBe(created.expiresAt.toUnixInteger());
  });

  it('moves the expiry when the caller passes an expiration deliberately', async () => {
    const created = await service.createSession('user-1', {}, factor());
    advance(Duration.fromObject({ days: 29 }));

    const rotated = await service.rotateSession(created.sessionToken, {}, Duration.fromObject({ days: 7 }));
    expect(rotated.session.expiresAt.diff(DateTime.utc()).as('days')).toBe(7);

    const updated = await service.updateSession(rotated.session.sessionToken, 'user-1', Duration.fromObject({ hours: 2 }));
    expect(updated.expiresAt.diff(DateTime.utc()).as('hours')).toBe(2);
    expect(ttlOf(rotated.session.sessionToken)?.as('hours')).toBe(2);
  });

  it('refuses to rotate a session already past its expiry and writes nothing', async () => {
    const created = await service.createSession('user-1', {}, factor());
    advance(Duration.fromObject({ days: 31 }));

    await expect(service.rotateSession(created.sessionToken)).rejects.toMatchObject({ statusCode: 401 });
    expect(cache.add).not.toHaveBeenCalledWith(`auth_session_successor_${created.sessionToken}`, expect.anything(), expect.anything());
  });
});

describe('a refresh token', () => {
  const expOf = (token: string | undefined) => (jsonwebtoken.decode(token!) as { exp: number }).exp;

  it('expires with a session shorter than the refresh lifetime', async () => {
    const session = await service.createSession('user-1', {}, factor(), Duration.fromObject({ hours: 1 }));

    const { refreshToken } = await service.issueTokenForSession(session.sessionToken);

    expect(expOf(refreshToken)).toBe(session.expiresAt.toUnixInteger());
  });

  it('is not extended past the session by a refresh or a rotation', async () => {
    const session = await service.createSession('user-1', {}, factor());
    const { refreshToken } = await service.issueTokenForSession(session.sessionToken);
    advance(Duration.fromObject({ days: 29, milliseconds: 250 }));

    const refreshed = await service.refreshSession(refreshToken!);
    const rotated = await service.rotateSession(session.sessionToken);

    expect(expOf(refreshed.refreshToken)).toBe(session.expiresAt.toUnixInteger());
    expect(expOf(rotated.refreshToken)).toBe(session.expiresAt.toUnixInteger());
  });

  it('keeps the configured lifetime when the session lasts longer', async () => {
    const session = await service.createSession('user-1', {}, factor(), Duration.fromObject({ days: 90 }));

    const { refreshToken } = await service.issueTokenForSession(session.sessionToken);

    expect(expOf(refreshToken)).toBe(DateTime.utc().plus(SESSION_LIFETIME).toUnixInteger());
  });

  it('is not issued for a session past its expiry that the cache still holds', async () => {
    const session = await service.createSession('user-1', {}, factor(), Duration.fromObject({ hours: 1 }));
    advance(Duration.fromObject({ hours: 1 }));

    await expect(service.issueTokenForSession(session.sessionToken)).rejects.toMatchObject({ statusCode: 401 });
  });
});
