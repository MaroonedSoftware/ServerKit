import { describe, it, expect, beforeEach } from 'vitest';
import { rateLimiterMiddleware } from '../../../src/middleware/server/rate.limiter.middleware.js';
import type { ServerKitContext } from '../../../src/serverkit.context.js';
import type { Next } from 'koa';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import { IsHttpError, HttpError } from '@maroonedsoftware/errors';

describe('rateLimiterMiddleware', () => {
  let mockCtx: ServerKitContext;
  let mockNext: Next;

  beforeEach(() => {
    mockNext = (() => Promise.resolve()) as Next;
    mockCtx = {
      ip: '192.168.1.1',
    } as unknown as ServerKitContext;
  });

  it('should return a middleware function', () => {
    const rateLimiter = new RateLimiterMemory({ points: 10, duration: 1 });
    const middleware = rateLimiterMiddleware(rateLimiter);

    expect(middleware).toBeTypeOf('function');
    expect(middleware.length).toBe(2);
  });

  it('should call next() when consume succeeds', async () => {
    const rateLimiter = new RateLimiterMemory({ points: 10, duration: 1 });
    const middleware = rateLimiterMiddleware(rateLimiter);
    let nextCalled = false;
    const next = (() => {
      nextCalled = true;
      return Promise.resolve();
    }) as Next;

    await middleware(mockCtx, next);

    expect(nextCalled).toBe(true);
  });

  it('should throw 429 HttpError when the rate limit is exceeded', async () => {
    const rateLimiter = new RateLimiterMemory({ points: 1, duration: 60 });
    const middleware = rateLimiterMiddleware(rateLimiter);

    await middleware(mockCtx, mockNext);

    let caught: unknown;
    try {
      await middleware(mockCtx, mockNext);
    } catch (e) {
      caught = e;
    }

    expect(IsHttpError(caught)).toBe(true);
    expect((caught as HttpError).statusCode).toBe(429);
  });

  it('should set retry-after, x-ratelimit-limit, x-ratelimit-remaining, and x-ratelimit-reset headers on 429', async () => {
    const rateLimiter = new RateLimiterMemory({ points: 1, duration: 60 });
    const middleware = rateLimiterMiddleware(rateLimiter);

    await middleware(mockCtx, mockNext);

    let caught: unknown;
    try {
      await middleware(mockCtx, mockNext);
    } catch (e) {
      caught = e;
    }

    expect(IsHttpError(caught)).toBe(true);
    const error = caught as HttpError;
    expect(error.headers).toBeDefined();
    expect(error.headers!['retry-after']).toBeDefined();
    expect(Number(error.headers!['retry-after'])).toBeGreaterThan(0);
    expect(error.headers!['x-ratelimit-limit']).toBe('1');
    expect(error.headers!['x-ratelimit-remaining']).toBe('0');
    expect(Number(error.headers!['x-ratelimit-reset'])).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it('should not call next when the rate limit is exceeded', async () => {
    const rateLimiter = new RateLimiterMemory({ points: 1, duration: 60 });
    const middleware = rateLimiterMiddleware(rateLimiter);

    await middleware(mockCtx, mockNext);

    let nextCallCount = 0;
    const next = (() => {
      nextCallCount++;
      return Promise.resolve();
    }) as Next;

    await expect(middleware(mockCtx, next)).rejects.toThrow();
    expect(nextCallCount).toBe(0);
  });

  it('should track limits per IP address', async () => {
    const rateLimiter = new RateLimiterMemory({ points: 1, duration: 60 });
    const middleware = rateLimiterMiddleware(rateLimiter);
    const otherCtx = { ip: '10.0.0.1' } as unknown as ServerKitContext;

    // Exhaust the limit for the first IP
    await middleware(mockCtx, mockNext);
    await expect(middleware(mockCtx, mockNext)).rejects.toThrow();

    // Second IP should still be allowed
    let nextCalled = false;
    const next = (() => {
      nextCalled = true;
      return Promise.resolve();
    }) as Next;
    await middleware(otherCtx, next);
    expect(nextCalled).toBe(true);
  });

  it('counts against the given key instead of the IP address', async () => {
    const middleware = rateLimiterMiddleware(new RateLimiterMemory({ points: 1, duration: 60 }), { key: ctx => ctx.path });
    const request = (ip: string, path: string) => middleware({ ip, path } as unknown as ServerKitContext, mockNext);

    await request('10.0.0.1', '/a');
    await expect(request('10.0.0.2', '/a')).rejects.toMatchObject({ statusCode: 429 });
    await expect(request('10.0.0.1', '/b')).resolves.toBeUndefined();
  });
});
