import type { PolicyService } from '@maroonedsoftware/policies';
import { DateTime, Duration } from 'luxon';
import type { RateLimiterCompatibleAbstract } from 'rate-limiter-flexible';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditRecorder } from '../../../src/audit/audit.recorder.js';
import type { AuditSink } from '../../../src/audit/audit.sink.js';
import type { AuthenticationAuditEvent } from '../../../src/audit/audit.event.js';
import { AuthenticationSessionService, AuthenticationSessionServiceOptions } from '../../../src/authentication.session.service.js';
import type { PasswordFactorRepository } from '../../../src/factors/password/password.factor.repository.js';
import { PasswordFactorService, type PasswordCredentialChangeOptions } from '../../../src/factors/password/password.factor.service.js';
import type { JwtProvider } from '../../../src/providers/jwt.provider.js';
import type { PasswordHashProvider } from '../../../src/providers/password.hash.provider.js';
import type { PasswordStrengthProvider } from '../../../src/providers/password.strength.provider.js';
import type { AuthenticationSessionFactor } from '../../../src/types.js';
import { MemoryCache } from '../../memory.cache.js';

const factor = (): AuthenticationSessionFactor => ({
  method: 'password',
  methodId: 'pw-1',
  kind: 'knowledge',
  issuedAt: DateTime.utc(),
  authenticatedAt: DateTime.utc(),
});

const stored = { id: 'pw-1', actorId: 'user-1', active: true, needsReset: false, value: { hash: 'h', salt: 's' } };

let events: AuthenticationAuditEvent[];
let sessions: AuthenticationSessionService;

const build = (sessionService?: AuthenticationSessionService) =>
  new PasswordFactorService(
    {
      getFactor: vi.fn(async () => stored),
      updateFactor: vi.fn(async () => stored),
      deleteFactor: vi.fn(async () => undefined),
      listPreviousPasswords: vi.fn(async () => []),
    } as unknown as PasswordFactorRepository,
    {} as RateLimiterCompatibleAbstract,
    {} as PasswordStrengthProvider,
    { hash: vi.fn(async () => ({ hash: 'h', salt: 's' })) } as unknown as PasswordHashProvider,
    { check: vi.fn(async () => ({ allowed: true })) } as unknown as PolicyService,
    new MemoryCache(),
    new AuditRecorder({ record: (event: AuthenticationAuditEvent) => void events.push(event) } as unknown as AuditSink),
    sessionService,
  );

beforeEach(() => {
  events = [];
  const jwt = { create: vi.fn(() => ({ token: 'jwt', decoded: {} })) } as unknown as JwtProvider;
  sessions = new AuthenticationSessionService(
    new AuthenticationSessionServiceOptions('iss', 'aud', Duration.fromObject({ hours: 1 })),
    new MemoryCache(),
    jwt,
  );
});

const changes: [string, (service: PasswordFactorService, options?: PasswordCredentialChangeOptions) => Promise<unknown>][] = [
  ['update', (service, options) => service.updatePasswordFactor('user-1', 'new-password', false, options)],
  ['change', (service, options) => service.changePassword('user-1', 'new-password', options)],
  ['delete', (service, options) => service.deleteFactor('user-1', options)],
];

describe.each(changes)('sessions after a password %s', (action, run) => {
  it('are all revoked by default, and nobody else is signed out', async () => {
    const mine = await sessions.createSession('user-1', {}, factor());
    const other = await sessions.createSession('user-2', {}, factor());

    await run(build(sessions));

    expect(await sessions.getSession(mine.sessionToken)).toBeUndefined();
    expect(await sessions.getSession(other.sessionToken)).toBeDefined();
    expect(events.at(-1)).toMatchObject({ type: 'password.sessions_revoked', actorId: 'user-1', data: { action, count: 1 } });
  });

  it('keep the one named by keepSessionToken, which can still rotate', async () => {
    const current = await sessions.createSession('user-1', {}, factor());
    const stolen = await sessions.createSession('user-1', {}, factor());

    await run(build(sessions), { keepSessionToken: current.sessionToken });

    expect(await sessions.getSession(stolen.sessionToken)).toBeUndefined();
    await expect(sessions.rotateSession(current.sessionToken)).resolves.toBeDefined();
  });

  it('are left alone with revokeSessions: false', async () => {
    const mine = await sessions.createSession('user-1', {}, factor());

    await run(build(sessions), { revokeSessions: false });

    expect(await sessions.getSession(mine.sessionToken)).toBeDefined();
    expect(events.filter(event => event.type.startsWith('password.sessions'))).toEqual([]);
  });

  it('raise an alarm event when no session service is bound', async () => {
    await run(build());
    expect(events.at(-1)).toMatchObject({ type: 'password.sessions_not_revoked', data: { action } });
  });
});

describe('revokeAllForSubject with exceptSessionToken', () => {
  it("does not spare another subject's session, or stop at a token that is not live", async () => {
    const mine = await sessions.createSession('user-1', {}, factor());
    const other = await sessions.createSession('user-2', {}, factor());

    await expect(sessions.revokeAllForSubject('user-1', 'logout', { exceptSessionToken: other.sessionToken })).resolves.toBe(1);

    expect(await sessions.getSession(mine.sessionToken)).toBeUndefined();
    expect((await sessions.getSession(other.sessionToken))?.revocationMarker).toBeUndefined();
    await expect(sessions.revokeAllForSubject('user-1', 'logout', { exceptSessionToken: 'gone' })).resolves.toBe(0);
  });
});
