import { Logger } from '@maroonedsoftware/logger';
import { DateTime, Duration } from 'luxon';
import { generateKeyPairSync } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthenticationSessionService, AuthenticationSessionServiceOptions } from '../../src/authentication.session.service.js';
import { JwtProvider } from '../../src/providers/jwt.provider.js';
import type { AuthenticationSessionFactor } from '../../src/types.js';
import { MemoryCache } from '../memory.cache.js';

/** `revokeAllForSubject` overlapping a write to one of the sessions it revokes. */

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

/** Runs a hook before the nth cache operation, so another request can be placed at every point of a flow. */
class SteppedCache extends MemoryCache {
  private remaining = -1;
  private hook?: () => Promise<unknown>;
  ran = false;

  before(operation: number, hook: () => Promise<unknown>) {
    this.remaining = operation;
    this.hook = hook;
    this.ran = false;
  }

  private async step() {
    if (!this.hook || this.remaining-- > 0) return;
    const hook = this.hook;
    this.hook = undefined;
    this.ran = true;
    await hook();
  }

  override async get(...args: Parameters<MemoryCache['get']>) {
    await this.step();
    return await super.get(...args);
  }
  override async set(...args: Parameters<MemoryCache['set']>) {
    await this.step();
    return await super.set(...args);
  }
  override async add(...args: Parameters<MemoryCache['add']>) {
    await this.step();
    return await super.add(...args);
  }
  override async update(...args: Parameters<MemoryCache['update']>) {
    await this.step();
    return await super.update(...args);
  }
  override async delete(...args: Parameters<MemoryCache['delete']>) {
    await this.step();
    return await super.delete(...args);
  }
  override async take(...args: Parameters<MemoryCache['take']>) {
    await this.step();
    return await super.take(...args);
  }
  override async setAdd(...args: Parameters<MemoryCache['setAdd']>) {
    await this.step();
    return await super.setAdd(...args);
  }
  override async setRemove(...args: Parameters<MemoryCache['setRemove']>) {
    await this.step();
    return await super.setRemove(...args);
  }
}

const factor = (): AuthenticationSessionFactor => ({
  issuedAt: DateTime.utc(),
  authenticatedAt: DateTime.utc(),
  method: 'password',
  methodId: 'password-1',
  kind: 'knowledge',
});

let cache: SteppedCache;
let service: AuthenticationSessionService;

beforeEach(() => {
  cache = new SteppedCache();
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() } as unknown as Logger;
  service = new AuthenticationSessionService(
    new AuthenticationSessionServiceOptions('issuer', 'console', Duration.fromObject({ hours: 1 })),
    cache,
    new JwtProvider(logger, privateKey),
  );
});

/** Run `operation` with a revocation placed before each of its cache operations in turn. */
const atEveryStep = async (operation: (sessionToken: string) => Promise<string>) => {
  let steps = 0;
  for (; ; steps++) {
    const subject = `user-${steps}`;
    const session = await service.createSession(subject, {}, factor());
    cache.before(steps, () => service.revokeAllForSubject(subject));
    const token = await operation(session.sessionToken).catch(() => undefined);
    if (!cache.ran) {
      cache.before(-1, async () => undefined);
      return steps;
    }
    const where = `revoked before cache operation ${steps}`;
    expect(await service.getSession(session.sessionToken), where).toBeUndefined();
    if (token) expect(await service.getSession(token), where).toBeUndefined();
    expect(await service.getSessionsForSubject(subject), where).toEqual([]);
  }
};

describe('revokeAllForSubject racing another request', () => {
  it('is not undone by an update', async () => {
    let calls = 0;
    const steps = await atEveryStep(async token => {
      const updated = await service.updateSession(token, `user-${calls++}`, undefined, { plan: 'pro' });
      return updated.sessionToken;
    });
    expect(steps).toBeGreaterThanOrEqual(3);
  });

  it('is not escaped by a rotation', async () => {
    const steps = await atEveryStep(async token => (await service.rotateSession(token)).session.sessionToken);
    expect(steps).toBeGreaterThanOrEqual(6);
  });

  it('is not undone when an overlapping rotation fails and puts the old session back', async () => {
    const session = await service.createSession('user-1', {}, factor());
    const setAdd = vi.spyOn(cache, 'setAdd').mockImplementationOnce(async () => {
      await service.revokeAllForSubject('user-1');
      throw new Error('cache down');
    });

    await expect(service.rotateSession(session.sessionToken)).rejects.toThrow('cache down');

    expect(setAdd).toHaveBeenCalled();
    expect(await service.getSession(session.sessionToken)).toBeUndefined();
    expect(await service.getSessionsForSubject('user-1')).toEqual([]);
  });
});

describe('sessions created after revokeAllForSubject', () => {
  it('rotate and update normally, straight away and repeatedly', async () => {
    await service.revokeAllForSubject('user-1', 'recovery');
    let { sessionToken } = await service.createSession('user-1', {}, factor());

    for (let i = 0; i < 3; i++) {
      await service.updateSession(sessionToken, 'user-1', undefined, { step: i });
      ({ sessionToken } = (await service.rotateSession(sessionToken)).session);
    }
    expect(await service.getSession(sessionToken)).toMatchObject({ claims: { step: 2 } });
  });

  it('do not carry the revocation marker into tokens', async () => {
    await service.revokeAllForSubject('user-1');
    const session = await service.createSession('user-1', {}, factor());
    const { accessToken } = await service.issueTokenForSession(session.sessionToken);
    const { jwtPayload } = await service.lookupSessionFromJwt(accessToken);
    expect(session.revocationMarker).toBeDefined();
    expect(JSON.stringify(jwtPayload)).not.toContain(session.revocationMarker);
  });

  it('leave other subjects alone', async () => {
    const other = await service.createSession('user-2', {}, factor());
    await service.revokeAllForSubject('user-1');
    await expect(service.rotateSession(other.sessionToken)).resolves.toBeDefined();
  });
});
