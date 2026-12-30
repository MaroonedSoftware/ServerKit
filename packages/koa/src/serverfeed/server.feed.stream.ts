import { ServerkitError } from '@maroonedsoftware/errors';
import { ServerFeed } from '@maroonedsoftware/serverfeed';
import { handleServerFeed, type ServerFeedContext } from '@maroonedsoftware/servercore/serverfeed';
import type { SseStreamOptions } from '@maroonedsoftware/servercore';
import { ServerKitRouter, type ServerKitRouterType } from '../serverkit.router.js';
import { requirePolicy } from '../middleware/router/require.policy.middleware.js';
import type { ServerKitContext } from '../serverkit.context.js';

/**
 * A koa adapter for `@maroonedsoftware/serverfeed`: a Server-Sent Events feed over the realtime
 * server feed bus. The bus-to-frame mapping is `handleServerFeed` from
 * `@maroonedsoftware/servercore/serverfeed`; this file only mounts it on a guarded Koa route.
 *
 * `@maroonedsoftware/serverfeed` is an optional peer of `@maroonedsoftware/koa`: this module is
 * reachable only via the `@maroonedsoftware/koa/serverfeed` subpath, so base koa users who never
 * import it don't need the peer installed.
 */

/** Options for {@link serverFeedRouter}. */
export interface ServerFeedRouterOptions extends SseStreamOptions {
  /** Route path to mount the stream on. Default `'/server/feed'`. */
  path?: string;
  /**
   * Policy passed to {@link requirePolicy} guarding the route. Required, because the feed is one
   * stream for the whole server and every subscriber sees all of it: name a policy only operators
   * pass. `MFA_SATISFIED_POLICY` (from `@maroonedsoftware/authentication`) admits any user signed in
   * with two factors, and `false` any valid session.
   */
  policy: string | false;
  /** How to obtain the bus for a request. Defaults to `ctx.container.get(ServerFeed)`. */
  resolveFeed?: (ctx: ServerKitContext) => ServerFeed;
}

/** Default bus resolver: pull {@link ServerFeed} from the request-scoped DI container. */
function defaultResolveFeed(ctx: ServerKitContext): ServerFeed {
  return ctx.container.get(ServerFeed);
}

/**
 * Build a {@link ServerKitRouterType} exposing `GET /server/feed` (configurable) as an
 * authenticated SSE feed over the server feed bus. Register the router with the server builder
 * like any other; register a {@link ServerFeed} instance in DI (or supply `resolveFeed`)
 * so the handler can find the bus.
 *
 * @param options - Path, policy, bus resolver, and stream tuning; see {@link ServerFeedRouterOptions}.
 * @returns A router with the SSE route mounted, guarded by {@link requirePolicy}.
 * @throws {ServerkitError} When no `policy` is given.
 *
 * @example
 * ```typescript
 * import { serverFeedRouter } from '@maroonedsoftware/koa/serverfeed';
 * builder.setupRoutes([serverFeedRouter({ policy: 'ops.feed.read' })]);
 * ```
 */
export function serverFeedRouter(options: ServerFeedRouterOptions): ServerKitRouterType {
  const { path = '/server/feed', policy, resolveFeed = defaultResolveFeed, ...streamOptions } = options;

  // The type requires it; this catches an untyped caller, whom `requirePolicy` would give its default.
  if (policy === undefined) {
    throw new ServerkitError('serverFeedRouter needs a policy: name one that only operators pass, or pass false to admit any valid session');
  }
  const router = ServerKitRouter();

  router.get(path, requirePolicy({ policy }), async ctx => {
    const feed = resolveFeed(ctx as unknown as ServerKitContext);
    handleServerFeed(ctx as unknown as ServerFeedContext, feed, streamOptions);
  });

  // `ServerKitRouterType` is the erased `Router<unknown, unknown>` (invariant in its context
  // type), so the concrete router needs a cast to satisfy it — the same cast callers would
  // otherwise apply when passing routers to `setupRoutes`.
  return router as unknown as ServerKitRouterType;
}
