import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DateTime, Duration } from 'luxon';
import type { CacheProvider } from '@maroonedsoftware/cache';
import { Logger } from '@maroonedsoftware/logger';
import { AuthenticationSessionService, AuthenticationSessionServiceOptions } from '../../src/authentication.session.service.js';
import { JwtProvider } from '../../src/providers/jwt.provider.js';
import type { AuthenticationSessionFactor } from '../../src/types.js';
import { generateKeyPairSync } from 'node:crypto';

/**
 * `createOrUpdateSession` with `{ rotate: true }` records the factor on a new
 * session instead of the existing one, so a copy of the old token does not gain it.
 */

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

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
  } as unknown as CacheProvider;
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

beforeEach(() => {
  cache = makeCache();
  service = new AuthenticationSessionService(
    new AuthenticationSessionServiceOptions('issuer', 'console', Duration.fromObject({ days: 30 }), Duration.fromObject({ days: 30 })),
    cache,
    new JwtProvider(makeLogger(), privateKey),
  );
});

describe('createOrUpdateSession with rotate', () => {
  it('records the factor on a new session and retires the old token', async () => {
    const created = await service.createSession('user-1', { plan: 'free' }, factor());

    const rotated = await service.createOrUpdateSession(created.sessionToken, 'user-1', { mfa: true }, factor('totp-1'), undefined, undefined, {
      rotate: true,
    });

    expect(rotated.sessionToken).not.toBe(created.sessionToken);
    expect(rotated.familyId).toBe(created.familyId);
    expect(rotated.expiresAt.toUnixInteger()).toBe(created.expiresAt.toUnixInteger());
    expect(rotated.claims).toEqual({ plan: 'free', mfa: true });
    expect(rotated.factors.map(item => item.methodId)).toEqual(['pw-1', 'totp-1']);

    expect(await service.getSession(created.sessionToken)).toBeUndefined();
    const stored = await service.getSession(rotated.sessionToken);
    expect(stored?.factors.map(item => item.methodId)).toEqual(['pw-1', 'totp-1']);
    expect(cache.add).toHaveBeenCalledWith(`auth_session_successor_${created.sessionToken}`, rotated.sessionToken, expect.anything());
  });

  it('mints no tokens itself, so the caller issues them for the new session as usual', async () => {
    const created = await service.createSession('user-1', {}, factor());

    const rotated = await service.createOrUpdateSession(created.sessionToken, 'user-1', {}, factor('totp-1'), undefined, undefined, { rotate: true });

    expect(rotated).not.toHaveProperty('accessToken');
    const tokens = await service.issueTokenForSession(rotated.sessionToken);
    const { session } = await service.lookupSessionFromJwt(tokens.accessToken);
    expect(session.sessionToken).toBe(rotated.sessionToken);
  });

  it('still updates in place without the option', async () => {
    const created = await service.createSession('user-1', {}, factor());

    const updated = await service.createOrUpdateSession(created.sessionToken, 'user-1', {}, factor('totp-1'));

    expect(updated.sessionToken).toBe(created.sessionToken);
    expect((await service.getSession(created.sessionToken))?.factors.map(item => item.methodId)).toEqual(['pw-1', 'totp-1']);
  });

  it('creates a session as before when there is none to rotate', async () => {
    const created = await service.createOrUpdateSession(undefined, 'user-1', {}, factor(), undefined, undefined, { rotate: true });

    expect(await service.getSession(created.sessionToken)).toBeDefined();
    expect(cache.take).not.toHaveBeenCalled();
  });

  it('refuses another subject before consuming the session', async () => {
    const created = await service.createSession('user-1', {}, factor());

    await expect(
      service.createOrUpdateSession(created.sessionToken, 'user-2', {}, factor('totp-1'), undefined, undefined, { rotate: true }),
    ).rejects.toMatchObject({ statusCode: 401 });

    expect(cache.take).not.toHaveBeenCalled();
    expect((await service.getSession(created.sessionToken))?.factors.map(item => item.methodId)).toEqual(['pw-1']);
  });

  it('rotates once when called concurrently for one session', async () => {
    const created = await service.createSession('user-1', {}, factor());

    const outcomes = await Promise.allSettled([
      service.createOrUpdateSession(created.sessionToken, 'user-1', {}, factor('totp-1'), undefined, undefined, { rotate: true }),
      service.createOrUpdateSession(created.sessionToken, 'user-1', {}, factor('totp-1'), undefined, undefined, { rotate: true }),
    ]);

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).toHaveLength(1);
  });
});
