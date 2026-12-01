import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DateTime, Duration } from 'luxon';
import jsonwebtoken from 'jsonwebtoken';
import type { CacheProvider } from '@maroonedsoftware/cache';
import { Logger } from '@maroonedsoftware/logger';
import { AuthenticationSessionService, AuthenticationSessionServiceOptions } from '../../src/authentication.session.service.js';
import { JwtProvider } from '../../src/providers/jwt.provider.js';
import type { AuthenticationSessionFactor } from '../../src/types.js';
import { AuditRecorder } from '../../src/audit/audit.recorder.js';
import type { AuditSink } from '../../src/audit/audit.sink.js';
import type { AuthenticationAuditEvent } from '../../src/audit/audit.event.js';
import { generateKeyPairSync } from 'node:crypto';

/**
 * A logout can end a session with only its refresh token. These tests use a real
 * JwtProvider so signature, audience and `exp` are genuinely checked, and fake
 * timers so the clock can be moved past a token's expiry.
 */

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const AUDIENCE = 'console';
const SESSION_LIFETIME = Duration.fromObject({ days: 30 });
const ACCESS_LIFETIME = Duration.fromObject({ hours: 1 });
const GRACE = Duration.fromObject({ seconds: 30 });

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

const makeService = (options: { audience?: string; grace?: Duration; cache?: CacheProvider } = {}) => {
  const cache = options.cache ?? makeCache();
  const events: AuthenticationAuditEvent[] = [];
  const service = new AuthenticationSessionService(
    new AuthenticationSessionServiceOptions(
      'issuer',
      options.audience ?? AUDIENCE,
      SESSION_LIFETIME,
      SESSION_LIFETIME,
      options.grace,
      ACCESS_LIFETIME,
    ),
    cache,
    new JwtProvider(makeLogger(), privateKey),
    new AuditRecorder({ record: (event: AuthenticationAuditEvent) => void events.push(event) } as unknown as AuditSink),
  );
  return { service, cache, events };
};

/** How many writes and deletes the cache has seen, to show a call changed nothing. */
const mutations = (cache: CacheProvider) =>
  [cache.set, cache.add, cache.update, cache.delete, cache.setAdd, cache.setRemove, cache.take].reduce(
    (total, fn) => total + vi.mocked(fn).mock.calls.length,
    0,
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(DateTime.fromISO('2026-11-01T00:00:00Z').toJSDate());
});

afterEach(() => {
  vi.useRealTimers();
});

describe('revokeByRefreshToken', () => {
  it('ends the session the token belongs to and returns what it ended', async () => {
    const { service } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);

    await expect(service.revokeByRefreshToken(tokens.refreshToken!)).resolves.toEqual({
      subject: 'user-1',
      sessionToken: session.sessionToken,
      count: 1,
    });

    expect(await service.getSession(session.sessionToken)).toBeUndefined();
    expect(await service.getSessionsForSubject('user-1')).toEqual([]);
  });

  it('works with an expired access token, which is the case it exists for', async () => {
    const { service } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);

    vi.setSystemTime(DateTime.utc().plus({ hours: 2 }).toJSDate());
    await expect(service.lookupSessionFromJwt(tokens.accessToken)).rejects.toMatchObject({ statusCode: 401 });

    await expect(service.revokeByRefreshToken(tokens.refreshToken!)).resolves.toMatchObject({ count: 1 });
    expect(await service.getSession(session.sessionToken)).toBeUndefined();
  });

  it('refuses a refresh with the same token afterwards', async () => {
    const { service } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);

    await service.revokeByRefreshToken(tokens.refreshToken!);

    await expect(service.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });
  });

  it('does not spend the token: revoking leaves its jti unclaimed', async () => {
    const { service, cache } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);

    await service.revokeByRefreshToken(tokens.refreshToken!);

    expect(cache.add).not.toHaveBeenCalled();
  });

  it('ends the whole family, including sessions a step-up rotated from it', async () => {
    const { service } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);
    const stepped = await service.rotateSession(session.sessionToken, { mfa: true });

    await expect(service.revokeByRefreshToken(tokens.refreshToken!)).resolves.toEqual({
      subject: 'user-1',
      sessionToken: session.sessionToken,
      count: 1,
    });

    expect(await service.getSession(stepped.session.sessionToken)).toBeUndefined();
    await expect(service.refreshSession(stepped.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });
  });

  it('still ends the family with a token one refresh behind', async () => {
    const { service } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const first = await service.issueTokenForSession(session.sessionToken);
    const second = await service.refreshSession(first.refreshToken!);

    await expect(service.revokeByRefreshToken(first.refreshToken!)).resolves.toMatchObject({ count: 1 });

    expect(await service.getSession(session.sessionToken)).toBeUndefined();
    await expect(service.refreshSession(second.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });
  });

  it('answers undefined for a token whose sessions are already gone', async () => {
    const { service } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);

    await service.revokeByRefreshToken(tokens.refreshToken!);

    await expect(service.revokeByRefreshToken(tokens.refreshToken!)).resolves.toBeUndefined();
  });

  it('answers undefined for an expired refresh token and changes nothing', async () => {
    const { service, cache } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);
    const before = mutations(cache);

    vi.setSystemTime(DateTime.utc().plus(SESSION_LIFETIME).plus({ minutes: 1 }).toJSDate());

    await expect(service.revokeByRefreshToken(tokens.refreshToken!)).resolves.toBeUndefined();
    expect(mutations(cache)).toBe(before);
    expect(await service.getSession(session.sessionToken)).toBeDefined();
  });

  it.each([
    ['garbage', 'not-a-jwt'],
    ['an empty string', ''],
  ])('answers undefined for %s and changes nothing', async (_, token) => {
    const { service, cache } = makeService();
    await service.createSession('user-1', {}, factor());
    const before = mutations(cache);

    await expect(service.revokeByRefreshToken(token)).resolves.toBeUndefined();
    expect(mutations(cache)).toBe(before);
  });

  it('refuses an access token presented in place of a refresh token', async () => {
    const { service, cache } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);
    const before = mutations(cache);

    await expect(service.revokeByRefreshToken(tokens.accessToken)).resolves.toBeUndefined();
    expect(mutations(cache)).toBe(before);
    expect(await service.getSession(session.sessionToken)).toBeDefined();
  });

  it('refuses a refresh token issued for another audience', async () => {
    const cache = makeCache();
    const { service: console } = makeService({ cache });
    const { service: mobile } = makeService({ cache, audience: 'mobile' });
    const session = await mobile.createSession('user-1', {}, factor());
    const tokens = await mobile.issueTokenForSession(session.sessionToken);
    const before = mutations(cache);

    await expect(console.revokeByRefreshToken(tokens.refreshToken!)).resolves.toBeUndefined();
    await expect(mobile.revokeByRefreshToken(tokens.refreshToken!, 'console')).resolves.toBeUndefined();
    expect(mutations(cache)).toBe(before);
    expect(await mobile.getSession(session.sessionToken)).toBeDefined();

    await expect(console.revokeByRefreshToken(tokens.refreshToken!, 'mobile')).resolves.toMatchObject({ count: 1 });
  });

  it("never lets one subject's token revoke another subject's session", async () => {
    const { service, cache } = makeService();
    const alice = await service.createSession('alice', {}, factor());
    const bob = await service.createSession('bob', {}, factor());
    await service.issueTokenForSession(alice.sessionToken);
    const before = mutations(cache);

    // Signed with the service's own key, so only the subject check stands in the way.
    const forged = jsonwebtoken.sign({ kind: 'refresh', jti: 'forged', familyId: bob.familyId, sessionToken: bob.sessionToken }, privateKey, {
      algorithm: 'RS256',
      subject: 'alice',
      issuer: 'issuer',
      audience: AUDIENCE,
      expiresIn: 3600,
    });

    await expect(service.revokeByRefreshToken(forged)).resolves.toBeUndefined();
    expect(mutations(cache)).toBe(before);
    expect(await service.getSession(bob.sessionToken)).toBeDefined();
    expect(await service.getSession(alice.sessionToken)).toBeDefined();
  });

  it('records each ended session as a logout, not a theft', async () => {
    const { service, events } = makeService();
    const session = await service.createSession('user-1', {}, factor());
    const tokens = await service.issueTokenForSession(session.sessionToken);

    await service.revokeByRefreshToken(tokens.refreshToken!);

    const revoked = events.filter(event => event.type === 'session.revoked');
    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toMatchObject({ actorId: 'user-1', data: { sessionToken: session.sessionToken, reason: 'logout' } });
    expect(events.some(event => event.type === 'session.family_revoked' || event.type === 'session.refresh_reuse_detected')).toBe(false);
  });

  it('does not let the reuse grace hand a revoked family its tokens back', async () => {
    const { service } = makeService({ grace: GRACE });
    const session = await service.createSession('user-1', {}, factor());
    const first = await service.issueTokenForSession(session.sessionToken);
    const second = await service.refreshSession(first.refreshToken!);

    // Inside the grace, a reuse of the first token would be answered with `second`.
    await expect(service.refreshSession(first.refreshToken!)).resolves.toEqual(second);

    await service.revokeByRefreshToken(second.refreshToken!);

    await expect(service.refreshSession(first.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.refreshSession(second.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });
  });
});
