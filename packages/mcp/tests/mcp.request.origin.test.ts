import { describe, it, expect } from 'vitest';
import { invalidAuthenticationSession } from '@maroonedsoftware/authentication';
import type { McpConfig } from '../src/mcp.config.js';
import { mcpOriginCheck, refusedMcpHeader } from '../src/mcp.request.origin.js';
import { makeAuthenticatedSession, makeContext } from './helpers.js';

const refused = (config: Partial<McpConfig>, headers: { host?: string; origin?: string }, context = makeContext()) =>
  refusedMcpHeader(config, context, name => headers[name as 'host' | 'origin']);

describe('refusedMcpHeader', () => {
  describe('on an endpoint serving an unauthenticated request, with no lists', () => {
    const open = { allowUnauthenticated: true };

    it.each(['localhost', 'localhost:3000', 'LOCALHOST:3000', 'app.localhost', '127.0.0.1:3000', '127.1.2.3', '[::1]:3000', '[::1]'])(
      'accepts the loopback host %s',
      host => {
        expect(refused(open, { host })).toBeUndefined();
      },
    );

    it.each([
      'evil.example',
      'localhost.evil.example',
      'evillocalhost',
      '127.0.0.1.evil.example',
      '192.168.1.5:3000',
      '0.0.0.0',
      '[::2]',
      'localhost:3000:1',
      '',
      undefined,
    ])('refuses the host %s', host => {
      expect(refused(open, { host })).toBe('Host');
    });

    it.each(['http://localhost:6274', 'https://127.0.0.1', 'http://[::1]:8080'])('accepts a page from this machine, %s', origin => {
      expect(refused(open, { host: 'localhost', origin })).toBeUndefined();
    });

    it.each(['https://evil.example', 'http://localhost.evil.example', 'http://localhost@evil.example', 'null', 'file://'])(
      'refuses the origin %s',
      origin => {
        expect(refused(open, { host: 'localhost', origin })).toBe('Origin');
      },
    );

    it('treats the unauthenticated sentinel as nobody', () => {
      const context = makeContext({ authenticationSession: invalidAuthenticationSession });
      expect(refused(open, { host: 'evil.example' }, context)).toBe('Host');
    });

    it('does not apply once somebody is authenticated, or a token is enforced', () => {
      const context = makeContext({ authenticationSession: makeAuthenticatedSession() });
      expect(refused(open, { host: 'mcp.example.com', origin: 'https://any.example' }, context)).toBeUndefined();
      expect(refused({ ...open, bearerToken: 'secret' }, { host: 'mcp.example.com' })).toBeUndefined();
    });

    it('lets each list replace its own half of the default', () => {
      expect(refused({ ...open, allowedHosts: ['mcp'] }, { host: 'mcp:3000' })).toBeUndefined();
      expect(refused({ ...open, allowedHosts: ['mcp'] }, { host: 'mcp:3000', origin: 'https://evil.example' })).toBe('Origin');
      expect(refused({ ...open, allowedOrigins: ['https://a.example'] }, { host: 'evil.example' })).toBe('Host');
    });
  });

  describe('with lists', () => {
    it('matches a host entry with a port exactly, and one without on any port', () => {
      expect(refused({ allowedHosts: ['a.example:3000'] }, { host: 'A.example:3000' })).toBeUndefined();
      expect(refused({ allowedHosts: ['a.example:3000'] }, { host: 'a.example:4000' })).toBe('Host');
      expect(refused({ allowedHosts: ['a.example'] }, { host: 'a.example:4000' })).toBeUndefined();
      expect(refused({ allowedHosts: ['a.example'] }, { host: 'a.example.evil.example' })).toBe('Host');
    });

    it('matches an origin whole, ignoring case and a trailing slash in the config', () => {
      expect(refused({ allowedOrigins: ['https://App.example.com/'] }, { origin: 'https://app.example.com' })).toBeUndefined();
      expect(refused({ allowedOrigins: ['https://app.example.com'] }, { origin: 'http://app.example.com' })).toBe('Origin');
      expect(refused({ allowedOrigins: ['https://app.example.com'] }, { origin: 'https://app.example.com:8443' })).toBe('Origin');
    });

    it('accepts a request with no origin, and refuses every other under an empty list', () => {
      expect(refused({ allowedOrigins: [] }, {})).toBeUndefined();
      expect(refused({ allowedOrigins: [] }, { origin: 'https://app.example.com' })).toBe('Origin');
      expect(refused({ allowedHosts: [] }, { host: 'localhost' })).toBe('Host');
    });
  });

  it('checks nothing with no lists and no open endpoint', () => {
    expect(refused({}, { host: 'anything', origin: 'https://any.example' })).toBeUndefined();
    expect(mcpOriginCheck({}, makeContext())).toBeUndefined();
  });
});
