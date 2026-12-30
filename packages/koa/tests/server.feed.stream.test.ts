import { describe, it, expect, vi } from 'vitest';
import { serverFeedRouter, type ServerFeedRouterOptions } from '../src/serverfeed/server.feed.stream.js';
import * as subpath from '../src/serverfeed.js';

describe('serverFeedRouter', () => {
  it('mounts the SSE route at the default path', () => {
    const router = serverFeedRouter({ policy: 'ops.feed.read' });
    const paths = (router as unknown as { stack: Array<{ path: string }> }).stack.map(l => l.path);
    expect(paths).toContain('/server/feed');
  });

  it('honors a custom path', () => {
    const router = serverFeedRouter({ path: '/ops/events', policy: false });
    const paths = (router as unknown as { stack: Array<{ path: string }> }).stack.map(l => l.path);
    expect(paths).toContain('/ops/events');
  });

  it('refuses to be built without a policy', () => {
    expect(() => serverFeedRouter({} as ServerFeedRouterOptions)).toThrow(/needs a policy/);
  });

  it('asserts the given policy before opening the stream', async () => {
    const router = serverFeedRouter({ policy: 'ops.feed.read' });
    const layer = (router as unknown as { stack: Array<{ stack: Array<(ctx: unknown, next: () => Promise<void>) => Promise<void>> }> }).stack[0]!;
    const assert = vi.fn().mockRejectedValue(new Error('denied'));
    const session = { sessionToken: 'session-1' };
    const next = vi.fn();

    await expect(layer.stack[0]!({ authenticationSession: session, container: { get: () => ({ assert }) } }, next)).rejects.toThrow('denied');

    expect(assert).toHaveBeenCalledWith('ops.feed.read', { session });
    expect(next).not.toHaveBeenCalled();
  });
});

describe('@maroonedsoftware/koa/serverfeed', () => {
  it('re-exports the shared handler and filter alongside the router', () => {
    expect(subpath.serverFeedRouter).toBeTypeOf('function');
    expect(subpath.handleServerFeed).toBeTypeOf('function');
    expect(subpath.serverFeedFilterFromQuery).toBeTypeOf('function');
  });
});
