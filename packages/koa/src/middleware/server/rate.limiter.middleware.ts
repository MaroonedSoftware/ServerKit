import { ServerKitContext } from '../../serverkit.context.js';
import { ServerKitMiddleware } from '../../serverkit.middleware.js';
import { consumeRateLimit, RateLimiter } from '@maroonedsoftware/servercore';

/**
 * DI token for an injected rate limiter, re-exported from `@maroonedsoftware/servercore` so
 * Koa apps keep importing it from here. Any concrete `rate-limiter-flexible` limiter
 * (e.g. `RateLimiterMemory`, `RateLimiterRedis`) can be registered against it.
 */
export { RateLimiter };

/** Options for {@link rateLimiterMiddleware}. */
export interface RateLimiterMiddlewareOptions {
  /**
   * The bucket a request counts against. Defaults to `ctx.ip`, which is the socket address unless the
   * server was built with `proxy: true`. In the default stack the limiter runs before authentication,
   * so there is no session to key on yet.
   */
  key?: (ctx: ServerKitContext) => string;
}

/**
 * Enforces rate limiting per client IP, or per `options.key`, using a `rate-limiter-flexible` instance.
 * Consumes one token per request; throws HTTP 429 (with `retry-after` and `x-ratelimit-*`
 * headers) when the limit is exceeded.
 *
 * @param rateLimiter - A {@link RateLimiter} instance (e.g. `RateLimiterMemory`, `RateLimiterRedis`).
 * @param options - Optional bucket key; see {@link RateLimiterMiddlewareOptions}.
 * @returns {@link ServerKitMiddleware} that consumes a token and continues or throws 429.
 */
export const rateLimiterMiddleware = (rateLimiter: RateLimiter, options: RateLimiterMiddlewareOptions = {}): ServerKitMiddleware => {
  const key = options.key ?? (ctx => ctx.ip);
  return async (ctx, next) => {
    await consumeRateLimit(rateLimiter, key(ctx));
    await next();
  };
};
