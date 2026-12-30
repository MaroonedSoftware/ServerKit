import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthenticationSessionService } from '../src/authentication.session.service.js';
import type { CacheProvider } from '@maroonedsoftware/cache';
import type { Logger } from '@maroonedsoftware/logger';
import type { JwtProvider } from '../src/providers/jwt.provider.js';
import type { AuthenticationSessionFactor } from '../src/types.js';
import { AuditRecorder } from '../src/audit/audit.recorder.js';
import { AuditSink } from '../src/audit/audit.sink.js';
import type { AuthenticationAuditEvent } from '../src/audit/audit.event.js';
import { DateTime, Duration } from 'luxon';

const makeCacheProvider = () =>
  ({
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    add: vi.fn().mockResolvedValue(true),
    update: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(null),
    setAdd: vi.fn().mockResolvedValue(true),
    setRemove: vi.fn().mockResolvedValue(true),
    setMembers: vi.fn().mockResolvedValue([]),
    take: vi.fn().mockResolvedValue(null),
  }) as unknown as CacheProvider;

const makeJwtProvider = () =>
  ({
    create: vi.fn().mockReturnValue({ token: 'access-jwt', decoded: { exp: 1700003600 } }),
    decode: vi.fn(),
  }) as unknown as JwtProvider;

const makeLogger = () =>
  ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }) as unknown as Logger;

/**
 * Live factor passed to service methods. Times are real `DateTime` instances —
 * the service serializes them at the cache boundary via `.toUnixInteger()`.
 */
const makeFactor = (overrides: Partial<AuthenticationSessionFactor> = {}): AuthenticationSessionFactor => ({
  issuedAt: DateTime.fromSeconds(1700000000),
  authenticatedAt: DateTime.fromSeconds(1700000000),
  method: 'password',
  methodId: 'pw-1',
  kind: 'knowledge',
  ...overrides,
});

const AUD = 'https://api.example.com';

const makeOptions = () => ({
  issuer: 'https://auth.example.com',
  audience: AUD,
  expiresIn: Duration.fromObject({ hours: 1 }),
  refreshExpiresIn: Duration.fromObject({ days: 30 }),
});

/** A recorder that keeps every event, for the tests that assert on lifecycle reporting. */
const makeCapturingRecorder = () => {
  const events: AuthenticationAuditEvent[] = [];
  const recorder = new AuditRecorder({ record: (e: AuthenticationAuditEvent) => void events.push(e) } as unknown as AuditSink);
  return { events, recorder };
};

/**
 * Stored shape — the JSON that `serializeSession` writes and `deserializeSession`
 * reads. Times are Unix integers.
 */
const makeStoredSession = (overrides: Record<string, unknown> = {}) => ({
  sessionToken: 'session-token',
  subject: 'user-1',
  issuedAt: 1700000000,
  expiresAt: 1700003600,
  lastAccessedAt: 1700000000,
  factors: [{ method: 'password', methodId: 'pw-1', kind: 'knowledge', issuedAt: 1700000000, authenticatedAt: 1700000000 }],
  claims: { role: 'admin' },
  familyId: 'family-1',
  ...overrides,
});

/**
 * A stored session that has not expired yet. `updateSession` refuses to write
 * back a session past its `expiresAt`, so tests that expect an update need one.
 */
const makeLiveStoredSession = (overrides: Record<string, unknown> = {}) =>
  makeStoredSession({ expiresAt: Math.floor(DateTime.utc().plus({ hours: 1 }).toSeconds()), ...overrides });

describe('AuthenticationSessionService', () => {
  let cache: ReturnType<typeof makeCacheProvider>;
  let jwtProvider: ReturnType<typeof makeJwtProvider>;
  let service: AuthenticationSessionService;

  beforeEach(() => {
    vi.restoreAllMocks();
    cache = makeCacheProvider();
    jwtProvider = makeJwtProvider();
    service = new AuthenticationSessionService(makeOptions(), cache, jwtProvider);
  });

  describe('createSession', () => {
    it('returns a session with correct subject and claims', async () => {
      vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('test-uuid' as ReturnType<typeof crypto.randomUUID>);
      cache.get = vi.fn().mockResolvedValue(null);

      const factor = makeFactor();
      const session = await service.createSession('user-1', { role: 'admin' }, factor);

      expect(session.sessionToken).toBe('test-uuid');
      expect(session.subject).toBe('user-1');
      expect(session.claims).toEqual({ role: 'admin' });
    });

    it('wraps a single factor in an array', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      const factor = makeFactor();
      const session = await service.createSession('user-1', {}, factor);
      expect(session.factors).toEqual([factor]);
    });

    it('accepts an array of factors', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      const factors = [makeFactor({ methodId: 'pw-1' }), makeFactor({ methodId: 'totp-1', method: 'authenticator', kind: 'possession' })];
      const session = await service.createSession('user-1', {}, factors);
      expect(session.factors).toHaveLength(2);
    });

    it('stores the session in cache', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('test-uuid' as ReturnType<typeof crypto.randomUUID>);
      await service.createSession('user-1', {}, makeFactor());
      expect(cache.set).toHaveBeenCalledWith('auth_session_test-uuid', expect.any(String), expect.any(Duration));
    });

    it('registers the token under the subject key', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('test-uuid' as ReturnType<typeof crypto.randomUUID>);
      await service.createSession('user-1', {}, makeFactor());
      expect(cache.setAdd).toHaveBeenCalledWith('auth_subject_sessions_user-1', 'test-uuid', { ttl: Duration.fromObject({ hours: 1 }) });
    });

    it('never writes the legacy subject list', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await service.createSession('user-1', {}, makeFactor());
      expect(cache.set).not.toHaveBeenCalledWith('auth_session_subject_user-1', expect.anything(), expect.anything());
    });
  });

  describe('updateSession', () => {
    it('throws 401 when the session does not exist', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await expect(service.updateSession('missing-token', 'user-1')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('throws 401 when the subject does not match the session', async () => {
      const session = makeStoredSession({ subject: 'user-1' });
      cache.get = vi.fn().mockResolvedValueOnce(JSON.stringify(session));
      await expect(service.updateSession('session-token', 'user-2')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('merges new claims into the existing session claims', async () => {
      const session = makeLiveStoredSession({ claims: { role: 'user' } });
      cache.get = vi.fn().mockResolvedValueOnce(JSON.stringify(session)).mockResolvedValueOnce(null);
      const updated = await service.updateSession('session-token', 'user-1', undefined, { plan: 'pro' });
      expect(updated.claims).toMatchObject({ role: 'user', plan: 'pro' });
    });

    it('adds a new factor when methodId is not already in the session', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValueOnce(JSON.stringify(session)).mockResolvedValueOnce(null);
      const newFactor = makeFactor({ methodId: 'totp-1', method: 'authenticator', kind: 'possession' });
      const updated = await service.updateSession('session-token', 'user-1', undefined, undefined, newFactor);
      expect(updated.factors).toHaveLength(2);
    });

    it('updates authenticatedAt for an existing factor by methodId', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValueOnce(JSON.stringify(session)).mockResolvedValueOnce(null);
      const updatedFactor = makeFactor({ methodId: 'pw-1', authenticatedAt: DateTime.fromSeconds(1700001000) });
      const updated = await service.updateSession('session-token', 'user-1', undefined, undefined, updatedFactor);
      expect(updated.factors).toHaveLength(1);
      expect(updated.factors[0]!.authenticatedAt.toUnixInteger()).toBe(1700001000);
    });

    it('calls cache.update with the serialised session', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValueOnce(JSON.stringify(session)).mockResolvedValueOnce(null);
      await service.updateSession('session-token', 'user-1');
      expect(cache.update).toHaveBeenCalledWith('auth_session_session-token', expect.any(String), expect.any(Duration));
    });
  });

  describe('createOrUpdateSession', () => {
    it('creates a new session when no token is provided', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      vi.spyOn(service, 'createSession' as keyof typeof service);
      await service.createOrUpdateSession(undefined, 'user-1', {}, makeFactor());
      expect(cache.set).toHaveBeenCalled();
    });

    it('creates a new session when the token does not resolve to a session', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await service.createOrUpdateSession('stale-token', 'user-1', {}, makeFactor());
      expect(cache.set).toHaveBeenCalled();
    });

    it('updates the existing session when the token resolves to a session', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValueOnce(JSON.stringify(session)).mockResolvedValueOnce(JSON.stringify(session)).mockResolvedValueOnce(null);
      await service.createOrUpdateSession('session-token', 'user-1', {}, makeFactor());
      expect(cache.update).toHaveBeenCalled();
    });
  });

  describe('lookupSessionFromJwt', () => {
    it('throws 401 when the JWT cannot be decoded', async () => {
      jwtProvider.decode = vi.fn().mockReturnValue(undefined);
      await expect(service.lookupSessionFromJwt('bad.jwt')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('throws 401 when no session exists for the JWT sessionToken', async () => {
      jwtProvider.decode = vi.fn().mockReturnValue({ sessionToken: 'missing-token', subject: 'user-1', aud: AUD });
      cache.get = vi.fn().mockResolvedValue(null);
      await expect(service.lookupSessionFromJwt('valid.jwt')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('throws 401 when the session subject does not match the JWT subject', async () => {
      const session = makeStoredSession({ subject: 'user-1' });
      jwtProvider.decode = vi.fn().mockReturnValue({ sessionToken: 'session-token', sub: 'user-2', aud: AUD });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));
      await expect(service.lookupSessionFromJwt('valid.jwt')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('returns the session and decoded JWT payload on success', async () => {
      const session = makeStoredSession({ subject: 'user-1' });
      const payload = { sessionToken: 'session-token', sub: 'user-1', aud: AUD };
      jwtProvider.decode = vi.fn().mockReturnValue(payload);
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));
      const result = await service.lookupSessionFromJwt('valid.jwt');
      expect(result.session.sessionToken).toBe('session-token');
      expect(result.jwtPayload).toBe(payload);
    });

    it('verifies signature and issuer in decode, and the audience itself', async () => {
      const session = makeStoredSession({ subject: 'user-1' });
      jwtProvider.decode = vi.fn().mockReturnValue({ sessionToken: 'session-token', sub: 'user-1', aud: AUD });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));

      await service.lookupSessionFromJwt('valid.jwt');

      // No audience argument: the service compares it, so a wrong one is told apart from a bad signature.
      expect(jwtProvider.decode).toHaveBeenCalledWith('valid.jwt', 'https://auth.example.com', undefined, false);
    });

    it('refuses a token for another audience before reading the cache', async () => {
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeOptions(), cache, jwtProvider, recorder);
      jwtProvider.decode = vi.fn().mockReturnValue({ sessionToken: 'session-token', sub: 'user-1', aud: 'https://mcp.example.com' });

      await expect(svc.lookupSessionFromJwt('valid.jwt')).rejects.toMatchObject({ statusCode: 401 });

      expect(cache.get).not.toHaveBeenCalled();
      expect(events).toMatchObject([
        { type: 'session.validation_failed', actorId: 'user-1', data: { sessionToken: 'session-token', reason: 'audience_mismatch' } },
      ]);
    });

    it('refuses a token for another audience than the one the caller expects', async () => {
      jwtProvider.decode = vi.fn().mockReturnValue({ sessionToken: 'session-token', sub: 'user-1', aud: AUD });

      await expect(service.lookupSessionFromJwt('valid.jwt', undefined, 'https://mcp.example.com')).rejects.toMatchObject({ statusCode: 401 });
      expect(cache.get).not.toHaveBeenCalled();
    });

    it('accepts a token whose audience the caller expects', async () => {
      const session = makeStoredSession({ subject: 'user-1' });
      jwtProvider.decode = vi.fn().mockReturnValue({ sessionToken: 'session-token', sub: 'user-1', aud: 'https://mcp.example.com' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));

      const result = await service.lookupSessionFromJwt('valid.jwt', undefined, 'https://mcp.example.com');

      expect(result.session.sessionToken).toBe('session-token');
    });

    it.each([
      ['a token audience list', ['https://other.example.com', AUD], undefined],
      ['an expected audience list', 'https://mcp.example.com', ['https://mcp.example.com', AUD]],
    ])('matches when %s shares a value', async (_label, aud, expected) => {
      const session = makeStoredSession({ subject: 'user-1' });
      jwtProvider.decode = vi.fn().mockReturnValue({ sessionToken: 'session-token', sub: 'user-1', aud });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));

      await expect(service.lookupSessionFromJwt('valid.jwt', undefined, expected)).resolves.toBeDefined();
    });

    it('refuses a token with no audience at all', async () => {
      jwtProvider.decode = vi.fn().mockReturnValue({ sessionToken: 'session-token', sub: 'user-1' });

      await expect(service.lookupSessionFromJwt('valid.jwt')).rejects.toMatchObject({ statusCode: 401 });
      expect(cache.get).not.toHaveBeenCalled();
    });

    it('skips the audience check on a service configured without one', async () => {
      const svc = new AuthenticationSessionService({ ...makeOptions(), audience: undefined as unknown as string }, cache, jwtProvider);
      const session = makeStoredSession({ subject: 'user-1' });
      jwtProvider.decode = vi.fn().mockReturnValue({ sessionToken: 'session-token', sub: 'user-1' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));

      await expect(svc.lookupSessionFromJwt('valid.jwt')).resolves.toBeDefined();
    });

    it('refuses a refresh token presented as an access token', async () => {
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeOptions(), cache, jwtProvider, recorder);
      jwtProvider.decode = vi.fn().mockReturnValue({
        kind: 'refresh',
        jti: 'jti-1',
        familyId: 'family-1',
        sessionToken: 'session-token',
        sub: 'user-1',
        aud: AUD,
      });

      await expect(svc.lookupSessionFromJwt('refresh.jwt')).rejects.toMatchObject({ statusCode: 401 });

      expect(cache.get).not.toHaveBeenCalled();
      expect(events).toMatchObject([{ type: 'session.validation_failed', actorId: 'user-1', data: { reason: 'refresh_token_presented' } }]);
    });
  });

  describe('deleteSession', () => {
    it('does nothing when the session does not exist', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await service.deleteSession('missing-token');
      expect(cache.delete).not.toHaveBeenCalled();
    });

    it('deletes the session key from cache', async () => {
      const session = makeStoredSession();
      cache.get = vi
        .fn()
        .mockResolvedValueOnce(JSON.stringify(session))
        .mockResolvedValueOnce(JSON.stringify(['session-token']));
      await service.deleteSession('session-token');
      expect(cache.delete).toHaveBeenCalledWith('auth_session_session-token');
    });

    it('removes the token from the subject session index', async () => {
      const session = makeStoredSession();
      cache.get = vi.fn().mockResolvedValueOnce(JSON.stringify(session));
      await service.deleteSession('session-token');
      expect(cache.setRemove).toHaveBeenCalledWith('auth_subject_sessions_user-1', 'session-token');
      expect(cache.update).not.toHaveBeenCalledWith('auth_session_subject_user-1', expect.anything());
    });
  });

  describe('getSession', () => {
    it('returns undefined when the session is not in cache', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      const result = await service.getSession('missing-token');
      expect(result).toBeUndefined();
    });

    it('parses the session from cache and revives DateTime fields', async () => {
      const stored = makeStoredSession();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(stored));
      const result = await service.getSession('session-token');

      expect(result).toBeDefined();
      expect(result!.sessionToken).toBe(stored.sessionToken);
      expect(result!.subject).toBe(stored.subject);
      expect(result!.claims).toEqual(stored.claims);
      expect(result!.issuedAt.toUnixInteger()).toBe(stored.issuedAt);
      expect(result!.expiresAt.toUnixInteger()).toBe(stored.expiresAt);
      expect(result!.lastAccessedAt.toUnixInteger()).toBe(stored.lastAccessedAt);
      expect(result!.factors).toHaveLength(1);
      expect(result!.factors[0]!.method).toBe('password');
      expect(result!.factors[0]!.methodId).toBe('pw-1');
      expect(result!.factors[0]!.kind).toBe('knowledge');
      expect(result!.factors[0]!.issuedAt.toUnixInteger()).toBe(1700000000);
      expect(result!.factors[0]!.authenticatedAt.toUnixInteger()).toBe(1700000000);
    });
  });

  describe('getSessionsForSubject', () => {
    it('returns an empty array when the subject has no sessions', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      const result = await service.getSessionsForSubject('user-1');
      expect(result).toEqual([]);
    });

    it('returns all sessions for the subject', async () => {
      const session = makeStoredSession();
      cache.get = vi
        .fn()
        .mockResolvedValueOnce(JSON.stringify(['session-token']))
        .mockResolvedValueOnce(JSON.stringify(session));
      const result = await service.getSessionsForSubject('user-1');
      expect(result).toHaveLength(1);
      expect(result[0]!.sessionToken).toBe('session-token');
    });

    it('omits sessions that no longer exist in cache, and drops them from the index', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      cache.setMembers = vi.fn().mockResolvedValue(['stale-token']);
      const result = await service.getSessionsForSubject('user-1');
      expect(result).toEqual([]);
      expect(cache.setRemove).toHaveBeenCalledWith('auth_subject_sessions_user-1', 'stale-token');
    });

    it('reads sessions from the index set', async () => {
      const session = makeStoredSession();
      cache.get = vi.fn(async (key: string) => (key === 'auth_session_session-token' ? JSON.stringify(session) : null));
      cache.setMembers = vi.fn().mockResolvedValue(['session-token']);
      const result = await service.getSessionsForSubject('user-1');
      expect(cache.setMembers).toHaveBeenCalledWith('auth_subject_sessions_user-1');
      expect(result.map(x => x.sessionToken)).toEqual(['session-token']);
    });

    it('still reads the legacy list, merged with the set and without duplicates', async () => {
      const store: Record<string, string> = {
        'auth_session_subject_user-1': JSON.stringify(['token-a', 'token-b']),
        'auth_session_token-a': JSON.stringify(makeStoredSession({ sessionToken: 'token-a' })),
        'auth_session_token-b': JSON.stringify(makeStoredSession({ sessionToken: 'token-b' })),
        'auth_session_token-c': JSON.stringify(makeStoredSession({ sessionToken: 'token-c' })),
      };
      cache.get = vi.fn(async (key: string) => store[key] ?? null);
      cache.setMembers = vi.fn().mockResolvedValue(['token-b', 'token-c']);
      const result = await service.getSessionsForSubject('user-1');
      expect(result.map(x => x.sessionToken).sort()).toEqual(['token-a', 'token-b', 'token-c']);
    });
  });

  describe('revokeAllForSubject', () => {
    // A stateful cache: revocation reads the subject index, then each session, then
    // removes each from the index as it goes. `seed` holds plain keys, `sets` the index.
    const makeStatefulCache = (seed: Record<string, string>, seedSets: Record<string, string[]> = {}) => {
      const store = new Map<string, string>(Object.entries(seed));
      const sets = new Map(Object.entries(seedSets).map(([key, members]) => [key, new Set(members)]));
      return {
        setAdd: vi.fn(async (key: string, member: string) => {
          const set = sets.get(key) ?? new Set<string>();
          sets.set(key, set);
          return set.has(member) ? false : (set.add(member), true);
        }),
        setRemove: vi.fn(async (key: string, member: string) => sets.get(key)?.delete(member) ?? false),
        setMembers: vi.fn(async (key: string) => [...(sets.get(key) ?? [])]),
        get: vi.fn(async (key: string) => store.get(key) ?? null),
        set: vi.fn(async (key: string, value: string) => {
          store.set(key, value);
        }),
        add: vi.fn(async () => true),
        update: vi.fn(async (key: string, value: string) => {
          store.set(key, value);
        }),
        delete: vi.fn(async (key: string) => {
          const had = store.has(key);
          store.delete(key);
          return had ? key : null;
        }),
        take: vi.fn(async (key: string) => {
          const value = store.get(key) ?? null;
          store.delete(key);
          return value;
        }),
      } as unknown as CacheProvider;
    };

    it('returns 0 and revokes nothing when the subject has no sessions', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await expect(service.revokeAllForSubject('user-1')).resolves.toBe(0);
      expect(cache.delete).not.toHaveBeenCalled();
    });

    it('revokes every session for the subject', async () => {
      const statefulCache = makeStatefulCache({
        'auth_session_subject_user-1': JSON.stringify(['token-a', 'token-b']),
        'auth_session_token-a': JSON.stringify(makeStoredSession({ sessionToken: 'token-a', familyId: undefined })),
        'auth_session_token-b': JSON.stringify(makeStoredSession({ sessionToken: 'token-b', familyId: undefined })),
      });
      service = new AuthenticationSessionService(makeOptions(), statefulCache, jwtProvider);

      await expect(service.revokeAllForSubject('user-1')).resolves.toBe(2);

      expect(await statefulCache.get('auth_session_token-a')).toBeNull();
      expect(await statefulCache.get('auth_session_token-b')).toBeNull();
    });

    it('reports one revocation per session with the supplied reason, plus the total', async () => {
      const { events, recorder } = makeCapturingRecorder();
      const statefulCache = makeStatefulCache({
        'auth_session_subject_user-1': JSON.stringify(['token-a', 'token-b']),
        'auth_session_token-a': JSON.stringify(makeStoredSession({ sessionToken: 'token-a', familyId: undefined })),
        'auth_session_token-b': JSON.stringify(makeStoredSession({ sessionToken: 'token-b', familyId: undefined })),
      });
      service = new AuthenticationSessionService(makeOptions(), statefulCache, jwtProvider, recorder);

      await service.revokeAllForSubject('user-1', 'recovery');

      const revoked = events.filter(e => e.type === 'session.revoked');
      expect(revoked).toHaveLength(2);
      expect(revoked.every(e => (e.data as { reason: string }).reason === 'recovery')).toBe(true);
      // The aggregate carries the count, which no per-session record does.
      expect(events.find(e => e.type === 'session.revoked_all')).toMatchObject({ data: { reason: 'recovery', count: 2 } });
    });

    it('revokes sessions listed in the index set and in the legacy list alike', async () => {
      const statefulCache = makeStatefulCache(
        {
          'auth_session_subject_user-1': JSON.stringify(['token-a']),
          'auth_session_token-a': JSON.stringify(makeStoredSession({ sessionToken: 'token-a', familyId: undefined })),
          'auth_session_token-b': JSON.stringify(makeStoredSession({ sessionToken: 'token-b', familyId: undefined })),
        },
        { 'auth_subject_sessions_user-1': ['token-b'] },
      );
      service = new AuthenticationSessionService(makeOptions(), statefulCache, jwtProvider);

      await expect(service.revokeAllForSubject('user-1')).resolves.toBe(2);

      expect(await statefulCache.get('auth_session_token-a')).toBeNull();
      expect(await statefulCache.get('auth_session_token-b')).toBeNull();
      expect(await statefulCache.setMembers('auth_subject_sessions_user-1')).toEqual([]);
    });

    it('skips index entries whose session has already expired out of cache', async () => {
      const statefulCache = makeStatefulCache({
        'auth_session_subject_user-1': JSON.stringify(['stale-token']),
      });
      service = new AuthenticationSessionService(makeOptions(), statefulCache, jwtProvider);

      await expect(service.revokeAllForSubject('user-1')).resolves.toBe(0);
    });
  });

  describe('subject index under concurrent writers', () => {
    // Every operation yields before it touches the store, so concurrent calls
    // interleave the way they do against a real cache over the network.
    // `setTicks` makes plain writes slower than everything else, which opens the
    // gaps a slow network write would.
    const makeInterleavingCache = (setTicks = 1) => {
      const store = new Map<string, string>();
      const sets = new Map<string, Set<string>>();
      const tick = () => new Promise(resolve => setImmediate(resolve));
      const ticks = async (n: number) => {
        for (let i = 0; i < n; i++) await tick();
      };
      return {
        get: vi.fn(async (key: string) => (await tick(), store.get(key) ?? null)),
        set: vi.fn(async (key: string, value: string) => (await ticks(setTicks), void store.set(key, value))),
        add: vi.fn(async (key: string, value: string) => (await tick(), store.has(key) ? false : (store.set(key, value), true))),
        update: vi.fn(async (key: string, value: string) => (await tick(), store.has(key) ? void store.set(key, value) : undefined)),
        delete: vi.fn(async (key: string) => (await tick(), store.delete(key) ? key : null)),
        setAdd: vi.fn(async (key: string, member: string) => {
          await tick();
          const set = sets.get(key) ?? new Set<string>();
          sets.set(key, set);
          return set.has(member) ? false : (set.add(member), true);
        }),
        setRemove: vi.fn(async (key: string, member: string) => (await tick(), sets.get(key)?.delete(member) ?? false)),
        setMembers: vi.fn(async (key: string) => (await tick(), [...(sets.get(key) ?? [])])),
      } as unknown as CacheProvider;
    };

    const ticks = async (n: number) => {
      for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve));
    };

    it('keeps every session created concurrently for one subject', async () => {
      service = new AuthenticationSessionService(makeOptions(), makeInterleavingCache(), jwtProvider);

      const created = await Promise.all(Array.from({ length: 8 }, () => service.createSession('user-1', {}, makeFactor())));

      const listed = await service.getSessionsForSubject('user-1');
      expect(listed.map(x => x.sessionToken).sort()).toEqual(created.map(x => x.sessionToken).sort());
    });

    it('revokes every session created concurrently for one subject', async () => {
      service = new AuthenticationSessionService(makeOptions(), makeInterleavingCache(), jwtProvider);

      const created = await Promise.all(Array.from({ length: 8 }, () => service.createSession('user-1', {}, makeFactor())));

      await expect(service.revokeAllForSubject('user-1')).resolves.toBe(created.length);
      for (const session of created) {
        expect(await service.getSession(session.sessionToken)).toBeUndefined();
      }
    });

    // Readers prune index members whose session is missing, which is only safe
    // because a session is stored before it is indexed. This pins that order.
    it('keeps a session created while the index is being read and pruned', async () => {
      service = new AuthenticationSessionService(makeOptions(), makeInterleavingCache(4), jwtProvider);
      await service.createSession('user-1', {}, makeFactor());

      // Start the read at several offsets into the create, so it lands on each step.
      for (let offset = 0; offset < 6; offset++) {
        const created = service.createSession('user-1', {}, makeFactor());
        await ticks(offset);
        const [session] = await Promise.all([created, service.getSessionsForSubject('user-1')]);

        const listed = await service.getSessionsForSubject('user-1');
        expect(listed.map(x => x.sessionToken)).toContain(session.sessionToken);
      }
    });

    it('keeps a session created while another for the same subject is deleted', async () => {
      service = new AuthenticationSessionService(makeOptions(), makeInterleavingCache(), jwtProvider);
      const doomed = await service.createSession('user-1', {}, makeFactor());

      const [, survivor] = await Promise.all([service.deleteSession(doomed.sessionToken), service.createSession('user-1', {}, makeFactor())]);

      const listed = await service.getSessionsForSubject('user-1');
      expect(listed.map(x => x.sessionToken)).toEqual([survivor.sessionToken]);
      await expect(service.revokeAllForSubject('user-1')).resolves.toBe(1);
    });
  });

  describe('issueTokenForSession', () => {
    it('throws 401 when the session does not exist', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await expect(service.issueTokenForSession('missing-token')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('calls jwtProvider.create with the session data', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));
      jwtProvider.create = vi.fn().mockReturnValue({ token: 'jwt', decoded: { exp: 3600 } });

      await service.issueTokenForSession('session-token');

      expect(jwtProvider.create).toHaveBeenCalledWith(
        expect.objectContaining({ sessionToken: 'session-token', claims: { role: 'admin' } }),
        'user-1',
        'https://auth.example.com',
        'https://api.example.com',
        expect.any(Duration),
      );
      const passedFactors = (jwtProvider.create as ReturnType<typeof vi.fn>).mock.calls[0]![0].factors;
      expect(passedFactors).toHaveLength(1);
      expect(passedFactors[0].methodId).toBe('pw-1');
      expect(passedFactors[0].authenticatedAt.toUnixInteger()).toBe(1700000000);
    });

    it('returns a Bearer token response with expiresIn as seconds-until-expiry, not the absolute exp timestamp', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));
      // exp is an absolute unix timestamp one hour in the future.
      const exp = Math.floor(DateTime.now().toSeconds()) + 3600;
      jwtProvider.create = vi.fn().mockReturnValue({ token: 'my-jwt', decoded: { exp } });

      const result = await service.issueTokenForSession('session-token');

      expect(result.accessToken).toBe('my-jwt');
      expect(result.tokenType).toBe('Bearer');
      // expiresIn is a short lifetime (~3600s), not the huge absolute timestamp.
      expect(result.expiresIn).toBeGreaterThan(3590);
      expect(result.expiresIn).toBeLessThanOrEqual(3600);
    });

    it('floors expiresIn at 0 when the token has already expired', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));
      const exp = Math.floor(DateTime.now().toSeconds()) - 3600;
      jwtProvider.create = vi.fn().mockReturnValue({ token: 'my-jwt', decoded: { exp } });

      const result = await service.issueTokenForSession('session-token');

      expect(result.expiresIn).toBe(0);
    });

    it('returns expiresIn=0 when the decoded JWT is missing an exp claim', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));
      jwtProvider.create = vi.fn().mockReturnValue({ token: 'my-jwt', decoded: {} });

      const result = await service.issueTokenForSession('session-token');

      expect(result.expiresIn).toBe(0);
    });

    it('includes scope from the decoded JWT when present', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));
      jwtProvider.create = vi.fn().mockReturnValue({ token: 'my-jwt', decoded: { exp: 3600, scope: ['read', 'write'] } });

      const result = await service.issueTokenForSession('session-token');

      expect(result.scope).toBe('read write');
    });

    it('returns empty scope when decoded JWT has no scope', async () => {
      const session = makeLiveStoredSession();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(session));
      jwtProvider.create = vi.fn().mockReturnValue({ token: 'my-jwt', decoded: { exp: 3600 } });

      const result = await service.issueTokenForSession('session-token');

      expect(result.scope).toBe('');
    });
  });

  describe('serialize / deserialize round-trip', () => {
    it('preserves all session and factor fields across the cache boundary', async () => {
      // Capture whatever the service writes to the cache and replay it on read.
      const store = new Map<string, string>();
      cache.get = vi.fn().mockImplementation(async (k: string) => store.get(k) ?? null);
      cache.set = vi.fn().mockImplementation(async (k: string, v: string) => {
        store.set(k, v);
      });

      const factor = makeFactor({
        method: 'fido',
        methodId: 'fido-key-1',
        kind: 'possession',
        issuedAt: DateTime.fromSeconds(1700000000),
        authenticatedAt: DateTime.fromSeconds(1700000500),
      });

      const created = await service.createSession('user-1', { plan: 'pro', roles: ['admin'] }, factor);
      const reloaded = await service.getSession(created.sessionToken);

      expect(reloaded).toBeDefined();
      expect(reloaded!.sessionToken).toBe(created.sessionToken);
      expect(reloaded!.subject).toBe('user-1');
      expect(reloaded!.claims).toEqual({ plan: 'pro', roles: ['admin'] });
      expect(reloaded!.issuedAt.toUnixInteger()).toBe(created.issuedAt.toUnixInteger());
      expect(reloaded!.expiresAt.toUnixInteger()).toBe(created.expiresAt.toUnixInteger());
      expect(reloaded!.lastAccessedAt.toUnixInteger()).toBe(created.lastAccessedAt.toUnixInteger());
      expect(reloaded!.factors).toHaveLength(1);
      expect(reloaded!.factors[0]!.method).toBe('fido');
      expect(reloaded!.factors[0]!.methodId).toBe('fido-key-1');
      expect(reloaded!.factors[0]!.kind).toBe('possession');
      expect(reloaded!.factors[0]!.issuedAt.toUnixInteger()).toBe(1700000000);
      expect(reloaded!.factors[0]!.authenticatedAt.toUnixInteger()).toBe(1700000500);
    });

    it('mints a familyId on createSession and round-trips it via getSession', async () => {
      const store = new Map<string, string>();
      cache.get = vi.fn().mockImplementation(async (k: string) => store.get(k) ?? null);
      cache.set = vi.fn().mockImplementation(async (k: string, v: string) => {
        store.set(k, v);
      });
      const created = await service.createSession('user-1', {}, makeFactor());
      expect(created.familyId).toBeDefined();
      expect(created.familyId).not.toBe('');
      const reloaded = await service.getSession(created.sessionToken);
      expect(reloaded?.familyId).toBe(created.familyId);
    });

    it('produces session DateTimes that survive a refresh via updateSession', async () => {
      // updateSession reads from cache, rewrites `expiresAt` to `now + expiration`,
      // and writes back — exercising the full DateTime ↔ Unix-int round-trip.
      const store = new Map<string, string>();
      cache.get = vi.fn().mockImplementation(async (k: string) => store.get(k) ?? null);
      cache.set = vi.fn().mockImplementation(async (k: string, v: string) => {
        store.set(k, v);
      });
      cache.update = vi.fn().mockImplementation(async (k: string, v: string) => {
        store.set(k, v);
      });

      const created = await service.createSession('user-1', {}, makeFactor());
      const beforeUpdate = DateTime.utc();
      const updated = await service.updateSession(created.sessionToken, 'user-1', Duration.fromObject({ minutes: 30 }));
      const afterUpdate = DateTime.utc();

      // Absolute, not additive: `expiresAt` is rewritten to `now + 30min`, so it must
      // fall within the [beforeUpdate, afterUpdate] window plus 30 minutes — not be
      // stacked on top of the original `createSession` expiry.
      const lowerBound = beforeUpdate.plus({ minutes: 30 }).toUnixInteger();
      const upperBound = afterUpdate.plus({ minutes: 30 }).toUnixInteger();
      expect(updated.expiresAt.toUnixInteger()).toBeGreaterThanOrEqual(lowerBound);
      expect(updated.expiresAt.toUnixInteger()).toBeLessThanOrEqual(upperBound);
      expect(updated.lastAccessedAt.toUnixInteger()).toBeGreaterThanOrEqual(created.lastAccessedAt.toUnixInteger());
    });

    it('does not stretch sessions past policy on repeated updateSession calls (absolute, not additive)', async () => {
      // Regression: an earlier implementation did `expiresAt = expiresAt.plus(expiration)`,
      // which let a chatty client extend a session well past its configured lifetime by
      // calling updateSession on every request.
      const store = new Map<string, string>();
      cache.get = vi.fn().mockImplementation(async (k: string) => store.get(k) ?? null);
      cache.set = vi.fn().mockImplementation(async (k: string, v: string) => {
        store.set(k, v);
      });
      cache.update = vi.fn().mockImplementation(async (k: string, v: string) => {
        store.set(k, v);
      });

      const created = await service.createSession('user-1', {}, makeFactor());
      const updated1 = await service.updateSession(created.sessionToken, 'user-1', Duration.fromObject({ minutes: 30 }));
      const updated2 = await service.updateSession(created.sessionToken, 'user-1', Duration.fromObject({ minutes: 30 }));

      // The two calls should yield expiries within ~a second of each other — definitely
      // not 30 minutes apart, which is what additive extension would produce.
      const delta = Math.abs(updated2.expiresAt.toUnixInteger() - updated1.expiresAt.toUnixInteger());
      expect(delta).toBeLessThan(5);
    });
  });

  /**
   * Shared in-memory cache + JWT stub used by the refresh / rotation / hook
   * suites. `cache.get/set/update/delete` operate on a Map so the service can
   * read what it wrote without each test painstakingly chaining
   * `mockResolvedValueOnce` calls. `jwtProvider.create` returns deterministic
   * tokens and `jwtProvider.decode` is stubbed per-test.
   */
  function makeLiveHarness() {
    const store = new Map<string, string>();
    const sets = new Map<string, Set<string>>();
    const cacheImpl = {
      get: vi.fn(async (k: string) => store.get(k) ?? null),
      set: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
      add: vi.fn(async (k: string, v: string) => {
        if (store.has(k)) return false;
        store.set(k, v);
        return true;
      }),
      update: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
      delete: vi.fn(async (k: string) => {
        store.delete(k);
        return null;
      }),
      setAdd: vi.fn(async (k: string, m: string) => {
        const set = sets.get(k) ?? new Set<string>();
        sets.set(k, set);
        return set.has(m) ? false : (set.add(m), true);
      }),
      setRemove: vi.fn(async (k: string, m: string) => sets.get(k)?.delete(m) ?? false),
      setMembers: vi.fn(async (k: string) => [...(sets.get(k) ?? [])]),
      take: vi.fn(async (k: string) => {
        const value = store.get(k) ?? null;
        store.delete(k);
        return value;
      }),
    } as unknown as CacheProvider;

    let nextToken = 0;
    const jwtImpl = {
      create: vi.fn((payload: Record<string, unknown>) => {
        const token = `jwt-${++nextToken}`;
        const exp = Math.floor(Date.now() / 1000) + 3600;
        return { token, decoded: { exp, _payload: payload } };
      }),
      decode: vi.fn(),
    } as unknown as JwtProvider;

    return { store, cache: cacheImpl, jwtProvider: jwtImpl, logger: makeLogger() };
  }

  describe('issueTokenForSession — refresh token + family seeding', () => {
    it('issues an access token AND a refresh token bound to the session family', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);

      const session = await svc.createSession('user-1', {}, makeFactor());
      const tokens = await svc.issueTokenForSession(session.sessionToken);

      expect(tokens.accessToken).toBeDefined();
      expect(tokens.refreshToken).toBeDefined();
      expect(tokens.tokenType).toBe('Bearer');

      // jwtProvider.create called twice — once for access, once for refresh.
      // The refresh-token payload (2nd call) carries the family + jti claims.
      const refreshPayload = (harness.jwtProvider.create as ReturnType<typeof vi.fn>).mock.calls[1]![0] as Record<string, unknown>;
      expect(refreshPayload.kind).toBe('refresh');
      expect(refreshPayload.familyId).toBe(session.familyId);
      expect(refreshPayload.sessionToken).toBe(session.sessionToken);
      expect(typeof refreshPayload.jti).toBe('string');
    });

    it('writes no shared family record that concurrent issuances would have to rewrite', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);

      const session = await svc.createSession('user-1', {}, makeFactor());
      await svc.issueTokenForSession(session.sessionToken);

      expect(harness.store.has(`auth_refresh_family_${session.familyId}`)).toBe(false);
      expect(harness.cache.update).not.toHaveBeenCalled();
    });
  });

  describe('refreshSession — rotation', () => {
    it('rotates jti, marks the previous jti consumed, and returns a fresh token pair', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const svcWithAudit = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider, recorder);

      const session = await svc.createSession('user-1', {}, makeFactor());
      const first = await svcWithAudit.issueTokenForSession(session.sessionToken);

      // The refresh-token payload from issueTokenForSession is what the
      // service would later get back via jwtProvider.decode on the wire.
      const firstRefreshPayload = (harness.jwtProvider.create as ReturnType<typeof vi.fn>).mock.calls[1]![0] as {
        kind: string;
        jti: string;
        familyId: string;
        sessionToken: string;
      };
      (harness.jwtProvider.decode as ReturnType<typeof vi.fn>).mockReturnValue({
        ...firstRefreshPayload,
        aud: AUD,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      const second = await svcWithAudit.refreshSession(first.refreshToken!);

      expect(second.accessToken).toBeDefined();
      expect(second.refreshToken).toBeDefined();
      expect(second.accessToken).not.toBe(first.accessToken);
      expect(second.refreshToken).not.toBe(first.refreshToken);

      // The previous jti is now marked consumed.
      expect(harness.store.get(`auth_refresh_consumed_${firstRefreshPayload.jti}`)).toBeDefined();

      // The refresh is reported, naming the jti it replaced.
      const refreshed = events.filter(e => e.type === 'session.refreshed');
      expect(refreshed).toHaveLength(1);
      expect(refreshed[0]).toMatchObject({ actorId: 'user-1', data: { previousJti: firstRefreshPayload.jti } });
    });

    it('rejects a replayed (consumed) refresh token AND revokes every session in the family', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider, recorder);

      const session = await svc.createSession('user-1', {}, makeFactor());
      const tokens = await svc.issueTokenForSession(session.sessionToken);
      const refreshPayload = (harness.jwtProvider.create as ReturnType<typeof vi.fn>).mock.calls[1]![0] as {
        kind: string;
        jti: string;
        familyId: string;
        sessionToken: string;
      };

      // First refresh succeeds — marks the original jti consumed.
      (harness.jwtProvider.decode as ReturnType<typeof vi.fn>).mockReturnValue({
        ...refreshPayload,
        aud: AUD,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      await svc.refreshSession(tokens.refreshToken!);

      // Replay the now-consumed original refresh token.
      await expect(svc.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });

      // Family is gone; session is gone.
      expect(harness.store.get(`auth_refresh_family_${session.familyId}`)).toBeUndefined();
      expect(harness.store.get(`auth_session_${session.sessionToken}`)).toBeUndefined();

      // The replay is reported as a failure, with the family teardown alongside it.
      const reuse = events.filter(e => e.type === 'session.refresh_reuse_detected');
      expect(reuse).toHaveLength(1);
      expect(reuse[0]).toMatchObject({
        outcome: 'failure',
        data: { familyId: session.familyId, jti: refreshPayload.jti, sessionToken: session.sessionToken },
      });
      expect(events.some(e => e.type === 'session.revoked' && (e.data as { reason: string }).reason === 'theft')).toBe(true);
      expect(events.find(e => e.type === 'session.family_revoked')).toMatchObject({ data: { familyId: session.familyId } });
    });

    /** Issue a first token pair and stub decode to hand back its refresh payload with the given audience. */
    const primeRefresh = async (svc: AuthenticationSessionService, harness: ReturnType<typeof makeLiveHarness>, aud: string | string[] = AUD) => {
      const session = await svc.createSession('user-1', {}, makeFactor());
      const tokens = await svc.issueTokenForSession(session.sessionToken);
      const refreshPayload = (harness.jwtProvider.create as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as { jti: string };
      (harness.jwtProvider.decode as ReturnType<typeof vi.fn>).mockReturnValue({
        ...refreshPayload,
        sub: 'user-1',
        aud,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      return { session, tokens, jti: refreshPayload.jti };
    };

    it('verifies signature and issuer in decode, and the audience itself', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const { tokens } = await primeRefresh(svc, harness);

      await svc.refreshSession(tokens.refreshToken!);

      // The refresh path keeps the default (falsy) ignoreExpiration and passes no audience.
      expect(harness.jwtProvider.decode).toHaveBeenCalledWith(tokens.refreshToken, 'https://auth.example.com', undefined, false);
    });

    it('refuses a refresh token for another audience without spending it', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider, recorder);
      const { tokens, jti } = await primeRefresh(svc, harness, 'https://mcp.example.com');
      events.length = 0;

      await expect(svc.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });

      expect(harness.store.has(`auth_refresh_consumed_${jti}`)).toBe(false);
      expect(events).toMatchObject([{ type: 'session.validation_failed', data: { reason: 'audience_mismatch' } }]);
    });

    it('accepts a refresh token whose audience the caller expects', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const { tokens } = await primeRefresh(svc, harness, 'https://mcp.example.com');

      await expect(svc.refreshSession(tokens.refreshToken!, ['https://mcp.example.com'])).resolves.toMatchObject({ tokenType: 'Bearer' });
    });

    it('runs the guard after the jti is claimed and hands it the session', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const { session, tokens, jti } = await primeRefresh(svc, harness);
      const guard = vi.fn(() => {
        expect(harness.store.has(`auth_refresh_consumed_${jti}`)).toBe(true);
      });

      await svc.refreshSession(tokens.refreshToken!, undefined, guard);

      expect(guard).toHaveBeenCalledWith(expect.objectContaining({ sessionToken: session.sessionToken, subject: 'user-1' }));
    });

    it('propagates what the guard throws, mints nothing, and leaves the jti spent', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const { tokens, jti } = await primeRefresh(svc, harness);
      const mintedBefore = (harness.jwtProvider.create as ReturnType<typeof vi.fn>).mock.calls.length;
      const refusal = new Error('wrong client');

      await expect(
        svc.refreshSession(tokens.refreshToken!, undefined, async () => {
          throw refusal;
        }),
      ).rejects.toBe(refusal);

      expect(harness.jwtProvider.create).toHaveBeenCalledTimes(mintedBefore);
      expect(harness.store.has(`auth_refresh_consumed_${jti}`)).toBe(true);
      // The legitimate holder's next presentation is now a replay.
      await expect(svc.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });
    });

    it('rejects a refresh token with a missing/wrong kind claim', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      (harness.jwtProvider.decode as ReturnType<typeof vi.fn>).mockReturnValue({
        // No `kind: 'refresh'` discriminator.
        jti: 'jti-1',
        familyId: 'family-1',
        sessionToken: 'session-token',
      });
      await expect(svc.refreshSession('bogus.jwt')).rejects.toMatchObject({ statusCode: 401 });
    });
  });

  describe('refreshSession reuse grace', () => {
    const GRACE = Duration.fromObject({ seconds: 30 });
    const makeGraceOptions = () => ({ ...makeOptions(), refreshReuseGrace: GRACE });

    /** Issue a first token pair and stub decode to hand back its refresh payload. */
    const prime = async (svc: AuthenticationSessionService, harness: ReturnType<typeof makeLiveHarness>) => {
      const session = await svc.createSession('user-1', {}, makeFactor());
      const tokens = await svc.issueTokenForSession(session.sessionToken);
      const payload = (harness.jwtProvider.create as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as { jti: string; familyId: string };
      (harness.jwtProvider.decode as ReturnType<typeof vi.fn>).mockReturnValue({
        ...payload,
        aud: AUD,
        exp: Math.floor(DateTime.now().toSeconds()) + 3600,
      });
      return { session, tokens, jti: payload.jti, familyId: payload.familyId };
    };

    it('gives two concurrent refreshes of one token the same pair', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeGraceOptions(), harness.cache, harness.jwtProvider, recorder);
      const { session, tokens, jti } = await prime(svc, harness);

      const [a, b] = await Promise.all([svc.refreshSession(tokens.refreshToken!), svc.refreshSession(tokens.refreshToken!)]);

      expect(a).toEqual(b);
      expect(harness.store.has(`auth_session_${session.sessionToken}`)).toBe(true);
      expect(events.some(e => e.type === 'session.refresh_reuse_detected')).toBe(false);
      expect(events.filter(e => e.type === 'session.refresh_reuse_within_grace')).toMatchObject([
        { category: 'session', outcome: 'success', data: { familyId: session.familyId, jti } },
      ]);
    });

    it('answers a replay inside the window with the pair the first refresh issued', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeGraceOptions(), harness.cache, harness.jwtProvider, recorder);
      const { session, tokens, jti } = await prime(svc, harness);

      const first = await svc.refreshSession(tokens.refreshToken!);
      const replayed = await svc.refreshSession(tokens.refreshToken!);

      expect(replayed).toEqual(first);
      expect(harness.store.get(`auth_refresh_result_${jti}`)).toBe(JSON.stringify(first));
      expect(harness.store.has(`auth_session_${session.sessionToken}`)).toBe(true);
      expect(events.some(e => e.type === 'session.family_revoked')).toBe(false);
    });

    it('revokes the family on a replay after the window', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeGraceOptions(), harness.cache, harness.jwtProvider, recorder);
      const { session, tokens, jti } = await prime(svc, harness);

      await svc.refreshSession(tokens.refreshToken!);
      // The window has passed: the result has expired and the claim is older than the grace.
      harness.store.delete(`auth_refresh_result_${jti}`);
      harness.store.set(`auth_refresh_consumed_${jti}`, DateTime.now().minus(GRACE).minus({ seconds: 1 }).toISO()!);

      await expect(svc.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });

      expect(harness.store.has(`auth_session_${session.sessionToken}`)).toBe(false);
      expect(events.some(e => e.type === 'session.refresh_reuse_detected')).toBe(true);
      expect(events.some(e => e.type === 'session.refresh_reuse_within_grace')).toBe(false);
    });

    it('revokes the family on a replay when no grace is set, and caches no result', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider, recorder);
      const { session, tokens, jti } = await prime(svc, harness);

      await svc.refreshSession(tokens.refreshToken!);
      expect(harness.store.has(`auth_refresh_result_${jti}`)).toBe(false);

      await expect(svc.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });

      expect(harness.store.has(`auth_session_${session.sessionToken}`)).toBe(false);
      expect(events.find(e => e.type === 'session.refresh_reuse_detected')).toMatchObject({ outcome: 'failure', data: { jti } });
      expect(events.some(e => e.type === 'session.refresh_reuse_within_grace')).toBe(false);
    });

    it('revokes the family on a replay of a token consumed with the legacy sentinel', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeGraceOptions(), harness.cache, harness.jwtProvider, recorder);
      const { session, tokens, jti } = await prime(svc, harness);
      // Consumed by an earlier version, which recorded no claim time.
      harness.store.set(`auth_refresh_consumed_${jti}`, '1');

      await expect(svc.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });

      expect(harness.store.has(`auth_session_${session.sessionToken}`)).toBe(false);
      expect(events.some(e => e.type === 'session.refresh_reuse_detected')).toBe(true);
    });

    it('treats a replay inside the window as theft when the guard refuses it', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeGraceOptions(), harness.cache, harness.jwtProvider);
      const { session, tokens } = await prime(svc, harness);

      await svc.refreshSession(tokens.refreshToken!);
      await expect(
        svc.refreshSession(tokens.refreshToken!, undefined, () => {
          throw new Error('wrong client');
        }),
      ).rejects.toMatchObject({ statusCode: 401 });

      expect(harness.store.has(`auth_session_${session.sessionToken}`)).toBe(false);
    });
  });

  describe('refreshSession — theft revocation across rotations', () => {
    /** The refresh-token claims minted by the most recent `create` call. */
    const lastRefreshPayload = (harness: ReturnType<typeof makeLiveHarness>) => {
      const calls = (harness.jwtProvider.create as ReturnType<typeof vi.fn>).mock.calls;
      return calls[calls.length - 1]![0] as { kind: string; jti: string; familyId: string; sessionToken: string };
    };
    const presenting = (harness: ReturnType<typeof makeLiveHarness>, payload: object) =>
      (harness.jwtProvider.decode as ReturnType<typeof vi.fn>).mockReturnValue({
        ...payload,
        aud: AUD,
        exp: Math.floor(DateTime.now().toSeconds()) + 3600,
      });

    it('revokes every session rotated from the one a replayed token was issued for', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);

      const original = await svc.createSession('user-1', {}, makeFactor());
      const tokens = await svc.issueTokenForSession(original.sessionToken);
      const stolen = lastRefreshPayload(harness);
      presenting(harness, stolen);
      await svc.refreshSession(tokens.refreshToken!);

      const stepUp = await svc.rotateSession(original.sessionToken, { acr: 'high' });
      const stepUpAgain = await svc.rotateSession(stepUp.session.sessionToken, { acr: 'higher' });

      presenting(harness, stolen);
      await expect(svc.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });

      expect(harness.store.has(`auth_session_${stepUp.session.sessionToken}`)).toBe(false);
      expect(harness.store.has(`auth_session_${stepUpAgain.session.sessionToken}`)).toBe(false);
    });

    it('leaves no live session when the revocation runs while a rotation is mid-flight', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);

      const session = await svc.createSession('user-1', {}, makeFactor());
      const tokens = await svc.issueTokenForSession(session.sessionToken);
      const stolen = lastRefreshPayload(harness);
      presenting(harness, stolen);
      await svc.refreshSession(tokens.refreshToken!);

      // Run the whole replay revocation in the gap after the rotation has loaded
      // the old session but before it links its successor: the walk cannot see a
      // session that does not exist yet, so only the marker can stop it.
      const add = vi.mocked(harness.cache.add).getMockImplementation()!;
      let replay: Promise<unknown> | undefined;
      vi.mocked(harness.cache.add).mockImplementation(async (key, value, options) => {
        if (key.startsWith('auth_session_successor_') && !replay) {
          replay = svc.refreshSession(tokens.refreshToken!);
          await replay.catch(() => undefined);
        }
        return add(key, value, options);
      });

      await expect(svc.rotateSession(session.sessionToken, { acr: 'high' })).rejects.toMatchObject({ statusCode: 401 });
      await expect(replay).rejects.toMatchObject({ statusCode: 401 });

      const liveSessions = [...harness.store.keys()].filter(
        key => key.startsWith('auth_session_') && !key.startsWith('auth_session_subject_') && !key.startsWith('auth_session_successor_'),
      );
      expect(liveSessions).toEqual([]);
    });

    it('refuses to rotate a session whose family was revoked', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const session = await svc.createSession('user-1', {}, makeFactor());
      harness.store.set(`auth_refresh_family_revoked_${session.familyId}`, '1');

      await expect(svc.rotateSession(session.sessionToken)).rejects.toMatchObject({ statusCode: 401 });

      const liveSessions = [...harness.store.keys()].filter(
        key => key.startsWith('auth_session_') && !key.startsWith('auth_session_subject_') && !key.startsWith('auth_session_successor_'),
      );
      // Consumed by the attempt and not put back: the family is revoked.
      expect(liveSessions).toEqual([]);
    });

    it('follows rotations made after the upgrade from the head a legacy family record lists', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);

      // Before the upgrade S1 -> S2 -> S3 rotated with no successor links, and the
      // family record held only the head, S3. A refresh token for S2 is still out.
      const s2 = await svc.createSession('user-1', {}, makeFactor());
      const tokens = await svc.issueTokenForSession(s2.sessionToken);
      const stolen = lastRefreshPayload(harness);
      presenting(harness, stolen);
      await svc.refreshSession(tokens.refreshToken!);
      const s3 = await svc.createSession('user-1', {}, makeFactor());
      harness.store.set(`auth_session_${s3.sessionToken}`, harness.store.get(`auth_session_${s3.sessionToken}`)!.replace(s3.familyId!, s2.familyId!));
      harness.store.delete(`auth_session_${s2.sessionToken}`);
      harness.store.set(`auth_refresh_family_${s2.familyId}`, JSON.stringify({ jtis: [], sessionTokens: [s3.sessionToken] }));

      // After the upgrade, S3 -> S4 links normally.
      const s4 = await svc.rotateSession(s3.sessionToken);

      presenting(harness, stolen);
      await expect(svc.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });

      expect(harness.store.has(`auth_session_${s4.session.sessionToken}`)).toBe(false);
    });

    it('also revokes sessions listed in a family record written by an earlier version', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);

      const session = await svc.createSession('user-1', {}, makeFactor());
      const other = await svc.createSession('user-1', {}, makeFactor());
      const tokens = await svc.issueTokenForSession(session.sessionToken);
      harness.store.set(
        `auth_refresh_family_${session.familyId}`,
        JSON.stringify({ jtis: [], sessionTokens: [session.sessionToken, other.sessionToken] }),
      );
      const payload = lastRefreshPayload(harness);
      presenting(harness, payload);
      await svc.refreshSession(tokens.refreshToken!);

      presenting(harness, payload);
      await expect(svc.refreshSession(tokens.refreshToken!)).rejects.toMatchObject({ statusCode: 401 });

      expect(harness.store.has(`auth_session_${other.sessionToken}`)).toBe(false);
      expect(harness.store.has(`auth_refresh_family_${session.familyId}`)).toBe(false);
    });
  });

  describe('rotateSession — privilege change', () => {
    it('mints a new sessionToken, preserves familyId, deletes the old session, fires hooks', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider, recorder);

      const old = await svc.createSession('user-1', { acr: 'low' }, makeFactor());
      const rotated = await svc.rotateSession(old.sessionToken, { acr: 'high', mfa_satisfied: true });

      expect(rotated.session.sessionToken).not.toBe(old.sessionToken);
      expect(rotated.session.familyId).toBe(old.familyId);
      expect(rotated.session.claims).toMatchObject({ acr: 'high', mfa_satisfied: true });
      expect(rotated.accessToken).toBeDefined();
      expect(rotated.refreshToken).toBeDefined();

      // Old session blob deleted; new session blob present.
      expect(harness.store.get(`auth_session_${old.sessionToken}`)).toBeUndefined();
      expect(harness.store.get(`auth_session_${rotated.session.sessionToken}`)).toBeDefined();

      // One rotation record naming both tokens, rather than a create/revoke pair
      // a consumer would have to correlate.
      const rotation = events.filter(e => e.type === 'session.rotated');
      expect(rotation).toHaveLength(1);
      expect(rotation[0]).toMatchObject({
        category: 'privilege',
        actorId: 'user-1',
        data: { previousSessionToken: old.sessionToken, sessionToken: rotated.session.sessionToken },
      });
    });

    it('throws 401 when the source session does not exist', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      await expect(svc.rotateSession('missing-token')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('records the factor it is given on the rotated session, in the one write that creates it', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const old = await svc.createSession('user-1', { acr: 'low' }, makeFactor());
      vi.mocked(harness.cache.update).mockClear();

      const totp = makeFactor({ method: 'authenticator', methodId: 'totp-1', kind: 'possession', authenticatedAt: DateTime.fromSeconds(1700000500) });
      const rotated = await svc.rotateSession(old.sessionToken, { acr: 'high' }, undefined, undefined, totp);

      expect(rotated.session.factors.map(f => f.methodId)).toEqual(['pw-1', 'totp-1']);
      const stored = JSON.parse(harness.store.get(`auth_session_${rotated.session.sessionToken}`) as string);
      expect(stored.factors.map((f: { methodId: string }) => f.methodId)).toEqual(['pw-1', 'totp-1']);
      // No follow-up write: the factor arrived with the session.
      expect(harness.cache.update).not.toHaveBeenCalled();
    });

    it('re-stamps a factor the session already holds rather than adding it twice', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const old = await svc.createSession('user-1', {}, makeFactor());

      const again = makeFactor({ authenticatedAt: DateTime.fromSeconds(1700000900) });
      const rotated = await svc.rotateSession(old.sessionToken, {}, undefined, undefined, again);

      expect(rotated.session.factors).toHaveLength(1);
      expect(rotated.session.factors[0]!.authenticatedAt.toUnixInteger()).toBe(1700000900);
    });

    it('puts the old session back without the factor when the rotation fails', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const old = await svc.createSession('user-1', {}, makeFactor());

      const set = vi.mocked(harness.cache.set).getMockImplementation()!;
      let failed = false;
      vi.mocked(harness.cache.set).mockImplementation(async (key, value, ttl) => {
        if (!failed && key.startsWith('auth_session_') && key !== `auth_session_${old.sessionToken}` && !key.startsWith('auth_session_subject_')) {
          failed = true;
          throw new Error('cache unavailable');
        }
        return set(key, value, ttl);
      });

      const totp = makeFactor({ method: 'authenticator', methodId: 'totp-1', kind: 'possession' });
      await expect(svc.rotateSession(old.sessionToken, {}, undefined, undefined, totp)).rejects.toThrow('cache unavailable');

      const restored = await svc.getSession(old.sessionToken);
      expect(restored?.factors.map(f => f.methodId)).toEqual(['pw-1']);
    });

    it('releases the successor slot when a rotation fails before it takes effect', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const old = await svc.createSession('user-1', { acr: 'low' }, makeFactor());

      const set = vi.mocked(harness.cache.set).getMockImplementation()!;
      let failed = false;
      vi.mocked(harness.cache.set).mockImplementation(async (key, value, ttl) => {
        if (!failed && key.startsWith('auth_session_') && key !== `auth_session_${old.sessionToken}` && !key.startsWith('auth_session_subject_')) {
          failed = true;
          throw new Error('cache unavailable');
        }
        return set(key, value, ttl);
      });

      await expect(svc.rotateSession(old.sessionToken, { acr: 'high' })).rejects.toThrow('cache unavailable');
      expect(harness.store.has(`auth_session_successor_${old.sessionToken}`)).toBe(false);
      expect(harness.store.has(`auth_session_${old.sessionToken}`)).toBe(true);

      const rotated = await svc.rotateSession(old.sessionToken, { acr: 'high' });
      expect(harness.store.get(`auth_session_successor_${old.sessionToken}`)).toBe(rotated.session.sessionToken);
    });

    it('keeps the session when a failed rotation could not release its successor link', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const old = await svc.createSession('user-1', { acr: 'low' }, makeFactor());

      const set = vi.mocked(harness.cache.set).getMockImplementation()!;
      let setFailed = false;
      vi.mocked(harness.cache.set).mockImplementation(async (key, value, ttl) => {
        if (!setFailed && key.startsWith('auth_session_') && key !== `auth_session_${old.sessionToken}` && !key.startsWith('auth_session_subject_')) {
          setFailed = true;
          throw new Error('cache unavailable');
        }
        return set(key, value, ttl);
      });
      const del = vi.mocked(harness.cache.delete).getMockImplementation()!;
      let deleteFailed = false;
      vi.mocked(harness.cache.delete).mockImplementation(async key => {
        if (!deleteFailed && key === `auth_session_successor_${old.sessionToken}`) {
          deleteFailed = true;
          throw new Error('cache unavailable');
        }
        return del(key);
      });

      // The release restores the session but leaves a stale successor link.
      await expect(svc.rotateSession(old.sessionToken, { acr: 'high' })).rejects.toThrow('cache unavailable');
      expect(harness.store.has(`auth_session_successor_${old.sessionToken}`)).toBe(true);
      expect(harness.store.has(`auth_session_${old.sessionToken}`)).toBe(true);

      // The next rotation trips over the stale link, and must not drop the session.
      await expect(svc.rotateSession(old.sessionToken, { acr: 'high' })).rejects.toMatchObject({ statusCode: 401 });
      expect(harness.store.has(`auth_session_${old.sessionToken}`)).toBe(true);
    });

    it('re-indexes the old session it puts back, in case a reader pruned it mid-rotation', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const old = await svc.createSession('user-1', { acr: 'low' }, makeFactor());

      const set = vi.mocked(harness.cache.set).getMockImplementation()!;
      let failed = false;
      vi.mocked(harness.cache.set).mockImplementation(async (key, value, ttl) => {
        if (!failed && key.startsWith('auth_session_') && key !== `auth_session_${old.sessionToken}`) {
          failed = true;
          // The old session is out of the cache while it rotates, so a concurrent
          // read finds its index entry dangling and prunes it.
          await svc.getSessionsForSubject('user-1');
          throw new Error('cache unavailable');
        }
        return set(key, value, ttl);
      });

      await expect(svc.rotateSession(old.sessionToken, { acr: 'high' })).rejects.toThrow('cache unavailable');

      const listed = await svc.getSessionsForSubject('user-1');
      expect(listed.map(x => x.sessionToken)).toEqual([old.sessionToken]);
      await expect(svc.revokeAllForSubject('user-1')).resolves.toBe(1);
    });

    it('does not put the old session back when its family was revoked during the failed rotation', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const old = await svc.createSession('user-1', { acr: 'low' }, makeFactor());

      const set = vi.mocked(harness.cache.set).getMockImplementation()!;
      let failed = false;
      vi.mocked(harness.cache.set).mockImplementation(async (key, value, ttl) => {
        if (!failed && key.startsWith('auth_session_') && key !== `auth_session_${old.sessionToken}` && !key.startsWith('auth_session_subject_')) {
          failed = true;
          // A theft revocation lands while this rotation is mid-flight.
          await set(`auth_refresh_family_revoked_${old.familyId}`, '1', ttl);
          throw new Error('cache unavailable');
        }
        return set(key, value, ttl);
      });

      await expect(svc.rotateSession(old.sessionToken, { acr: 'high' })).rejects.toThrow('cache unavailable');
      expect(harness.store.has(`auth_session_${old.sessionToken}`)).toBe(false);
    });

    it('links exactly one replacement when the same session is rotated concurrently', async () => {
      const harness = makeLiveHarness();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider);
      const old = await svc.createSession('user-1', { acr: 'low' }, makeFactor());

      const outcomes = await Promise.allSettled([
        svc.rotateSession(old.sessionToken, { acr: 'high' }),
        svc.rotateSession(old.sessionToken, { acr: 'high' }),
      ]);

      const winners = outcomes.filter(outcome => outcome.status === 'fulfilled');
      expect(winners).toHaveLength(1);
      expect(outcomes.filter(outcome => outcome.status === 'rejected')).toEqual([
        expect.objectContaining({ reason: expect.objectContaining({ statusCode: 401 }) }),
      ]);
      const liveSessions = [...harness.store.keys()].filter(
        key => key.startsWith('auth_session_') && !key.startsWith('auth_session_subject_') && !key.startsWith('auth_session_successor_'),
      );
      expect(liveSessions).toEqual([`auth_session_${winners[0]!.value.session.sessionToken}`]);
      expect(harness.store.get(`auth_session_successor_${old.sessionToken}`)).toBe(winners[0]!.value.session.sessionToken);
    });
  });

  describe('lifecycle reporting — robustness', () => {
    it('completes the operation when the audit sink throws', async () => {
      const harness = makeLiveHarness();
      const failing = new AuditRecorder(
        {
          record: () => {
            throw new Error('sink exploded');
          },
        } as unknown as AuditSink,
        undefined,
        harness.logger,
      );
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider, failing);

      // An audit outage must not become a login outage.
      const session = await svc.createSession('user-1', {}, makeFactor());
      expect(session.sessionToken).toBeDefined();
      expect(harness.logger.error).toHaveBeenCalledWith('audit.sink_failed', expect.objectContaining({ type: 'session.created' }));
    });

    it('records a validation failure with the actor it can still attribute', async () => {
      const harness = makeLiveHarness();
      const { events, recorder } = makeCapturingRecorder();
      const svc = new AuthenticationSessionService(makeOptions(), harness.cache, harness.jwtProvider, recorder);
      // `sub` is the claim the service reads, and is what makes the record attributable.
      (harness.jwtProvider.decode as ReturnType<typeof vi.fn>).mockReturnValue({
        sessionToken: 'ghost-token',
        sub: 'user-1',
        aud: AUD,
      });

      await expect(svc.lookupSessionFromJwt('bad.jwt')).rejects.toMatchObject({ statusCode: 401 });

      // The subject comes off the token, so the record is attributable even
      // though the session itself is gone.
      expect(events).toMatchObject([
        {
          type: 'session.validation_failed',
          outcome: 'failure',
          actorId: 'user-1',
          data: { sessionToken: 'ghost-token', reason: 'session_not_found' },
        },
      ]);
    });
  });
});
