import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DateTime, Duration } from 'luxon';
import jsonwebtoken from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import { Logger } from '@maroonedsoftware/logger';
import {
  AuthenticationSessionService,
  AuthenticationSessionServiceOptions,
  type AccessTokenContent,
} from '../../src/authentication.session.service.js';
import { JwtProvider } from '../../src/providers/jwt.provider.js';
import type { AuthenticationSession, AuthenticationSessionFactor } from '../../src/types.js';
import { MemoryCache } from '../memory.cache.js';

/**
 * An access token is signed, not encrypted, so what it carries is what its holder can read. The
 * server only ever needs the `sessionToken`.
 */

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const jwt = new JwtProvider({ error: vi.fn() } as unknown as Logger, privateKey);

const RESOURCE = 'https://api.example.com/mcp';
const claims = { plan: 'pro', email: 'user@example.com' };
const oauth = { clientId: 'client-1', resource: RESOURCE, scope: ['read'] };
const factor: AuthenticationSessionFactor = {
  issuedAt: DateTime.utc(),
  authenticatedAt: DateTime.utc(),
  method: 'password',
  methodId: 'pw-1',
  kind: 'knowledge',
};

let cache: MemoryCache;
beforeEach(() => {
  cache = new MemoryCache();
});

const makeService = (content?: AccessTokenContent) =>
  new AuthenticationSessionService(
    new AuthenticationSessionServiceOptions('issuer', 'console', Duration.fromObject({ hours: 1 }), undefined, undefined, undefined, content),
    cache,
    jwt,
  );

const contentOf = (token: string) => {
  const { iat: _iat, exp: _exp, iss: _iss, sub: _sub, aud: _aud, ...rest } = jsonwebtoken.decode(token) as Record<string, unknown>;
  return rest;
};
const issue = async (service: AuthenticationSessionService, session: AuthenticationSession) =>
  contentOf((await service.issueTokenForSession(session.sessionToken)).accessToken);

describe('by default', () => {
  it("carries an ordinary session's claims and factors", async () => {
    const service = makeService();
    const session = await service.createSession('user-1', claims, factor);

    expect(await issue(service, session)).toMatchObject({ sessionToken: session.sessionToken, claims, factors: [{ methodId: 'pw-1' }] });
  });

  it('carries only the session token for a session with its own audience, through a refresh and a rotation', async () => {
    const service = makeService();
    const session = await service.createSession('user-1', claims, factor, undefined, undefined, RESOURCE);
    const issued = await service.issueTokenForSession(session.sessionToken);
    const refreshed = await service.refreshSession(issued.refreshToken!, RESOURCE);
    const rotated = await service.rotateSession(session.sessionToken);

    expect(contentOf(issued.accessToken)).toEqual({ sessionToken: session.sessionToken });
    expect(contentOf(refreshed.accessToken)).toEqual({ sessionToken: session.sessionToken });
    expect(contentOf(rotated.accessToken)).toEqual({ sessionToken: rotated.session.sessionToken });
  });

  it("carries only the session token for an OAuth grant's session, and the lookup still returns all of it", async () => {
    const service = makeService();
    const session = await service.createSession('user-1', { ...claims, oauth }, factor);
    const { accessToken } = await service.issueTokenForSession(session.sessionToken);

    expect(contentOf(accessToken)).toEqual({ sessionToken: session.sessionToken });
    const found = await service.lookupSessionFromJwt(accessToken);
    expect(found.session.claims).toEqual({ ...claims, oauth });
    expect(found.session.factors).toHaveLength(1);
  });
});

describe('accessTokenContent', () => {
  it("'session' carries claims and factors for every session", async () => {
    const service = makeService('session');
    const session = await service.createSession('user-1', claims, factor, undefined, undefined, RESOURCE);

    expect(await issue(service, session)).toMatchObject({ claims, factors: [{ methodId: 'pw-1' }] });
  });

  it("'reference' carries only the session token for every session", async () => {
    const service = makeService('reference');
    const session = await service.createSession('user-1', claims, factor);

    expect(await issue(service, session)).toEqual({ sessionToken: session.sessionToken });
  });

  it('a list carries the named claims it finds and no factors', async () => {
    const service = makeService(['plan', 'missing']);
    const session = await service.createSession('user-1', claims, factor);

    expect(await issue(service, session)).toEqual({ sessionToken: session.sessionToken, claims: { plan: 'pro' } });
  });
});
