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
 * An access token can live for less than its session. These tests use a real
 * JwtProvider so `exp` is genuinely signed and enforced, and fake timers so the
 * clock both jsonwebtoken and Luxon read can be moved past it.
 */

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const AUDIENCE = 'console';
const SESSION_LIFETIME = Duration.fromObject({ days: 30 });
const ACCESS_LIFETIME = Duration.fromObject({ hours: 1 });

/** Map-backed cache. Entries never expire on their own, so a session is alive until deleted. */
const makeCache = () => {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => void store.set(key, value)),
    add: vi.fn(async (key: string, value: string) => (store.has(key) ? false : (store.set(key, value), true))),
    update: vi.fn(async (key: string, value: string) => void store.set(key, value)),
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
  } as unknown as CacheProvider;
};

const makeLogger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() }) as unknown as Logger;

const factor = (): AuthenticationSessionFactor => ({
  issuedAt: DateTime.utc(),
  authenticatedAt: DateTime.utc(),
  method: 'password',
  methodId: 'pw-1',
  kind: 'knowledge',
});

const lifetimeOf = (token: string) => {
  const { iat, exp } = jsonwebtoken.decode(token) as { iat: number; exp: number };
  return exp - iat;
};

const makeService = (accessTokenExpiresIn?: Duration) =>
  new AuthenticationSessionService(
    new AuthenticationSessionServiceOptions('issuer', AUDIENCE, SESSION_LIFETIME, SESSION_LIFETIME, undefined, accessTokenExpiresIn),
    makeCache(),
    new JwtProvider(makeLogger(), privateKey),
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(DateTime.fromISO('2026-11-01T00:00:00Z').toJSDate());
});

afterEach(() => {
  vi.useRealTimers();
});

describe('accessTokenExpiresIn', () => {
  it('mints the access token for its own lifetime and leaves the session and refresh token at theirs', async () => {
    const service = makeService(ACCESS_LIFETIME);
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);

    expect(lifetimeOf(tokens.accessToken)).toBe(ACCESS_LIFETIME.as('seconds'));
    expect(tokens.expiresIn).toBe(ACCESS_LIFETIME.as('seconds'));
    expect(lifetimeOf(tokens.refreshToken!)).toBe(SESSION_LIFETIME.as('seconds'));
    expect(session.expiresAt.diff(session.issuedAt).as('days')).toBe(30);
  });

  it('refuses an access token past its own lifetime while its session is alive, and refresh issues a fresh one', async () => {
    const service = makeService(ACCESS_LIFETIME);
    const session = await service.createSession('user-1', {}, factor());
    const first = await service.issueTokenForSession(session.sessionToken);

    await expect(service.lookupSessionFromJwt(first.accessToken)).resolves.toMatchObject({ session: { sessionToken: session.sessionToken } });

    vi.setSystemTime(DateTime.utc().plus({ hours: 1, minutes: 1 }).toJSDate());

    await expect(service.lookupSessionFromJwt(first.accessToken)).rejects.toMatchObject({ statusCode: 401 });
    expect(await service.getSession(session.sessionToken)).toBeDefined();

    const renewed = await service.refreshSession(first.refreshToken!);
    expect(renewed.accessToken).not.toBe(first.accessToken);
    expect(lifetimeOf(renewed.accessToken)).toBe(ACCESS_LIFETIME.as('seconds'));
    await expect(service.lookupSessionFromJwt(renewed.accessToken)).resolves.toMatchObject({ session: { sessionToken: session.sessionToken } });
  });

  it('keeps the session usable through refreshes for longer than one access token lives', async () => {
    const service = makeService(ACCESS_LIFETIME);
    const session = await service.createSession('user-1', {}, factor());
    let tokens = await service.issueTokenForSession(session.sessionToken);

    for (let hour = 0; hour < 5; hour += 1) {
      vi.setSystemTime(DateTime.utc().plus({ minutes: 59 }).toJSDate());
      tokens = await service.refreshSession(tokens.refreshToken!);
    }

    await expect(service.lookupSessionFromJwt(tokens.accessToken)).resolves.toBeDefined();
  });

  it('falls back to expiresIn when unset, as before', async () => {
    const service = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);

    expect(lifetimeOf(tokens.accessToken)).toBe(SESSION_LIFETIME.as('seconds'));
  });

  it('takes a per-call lifetime for a token that is never refreshed, and refresh goes back to the configured one', async () => {
    const service = makeService(ACCESS_LIFETIME);
    const session = await service.createSession('user-1', {}, factor());
    const pass = await service.issueTokenForSession(session.sessionToken, Duration.fromObject({ hours: 6 }));

    expect(lifetimeOf(pass.accessToken)).toBe(Duration.fromObject({ hours: 6 }).as('seconds'));

    vi.setSystemTime(DateTime.utc().plus({ hours: 5 }).toJSDate());
    await expect(service.lookupSessionFromJwt(pass.accessToken)).resolves.toBeDefined();

    const renewed = await service.refreshSession(pass.refreshToken!);
    expect(lifetimeOf(renewed.accessToken)).toBe(ACCESS_LIFETIME.as('seconds'));
  });
});
