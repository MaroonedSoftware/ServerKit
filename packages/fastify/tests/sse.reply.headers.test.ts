import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerFeed } from '@maroonedsoftware/serverfeed';
import { corsPlugin } from '../src/plugins/cors.plugin.js';
import { openSseReply } from '../src/sse/sse.reply.js';
import { serverFeedRoutes } from '../src/serverfeed/server.feed.routes.js';
import { createTestApp, minimalPlugins } from './test.app.js';

/** What a client of a real server receives when a stream takes over a reply with headers already set. */

const ORIGIN = 'https://app.example.com';

let close: (() => Promise<unknown>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

const headersOf = async (path: string): Promise<http.IncomingHttpHeaders> => {
  const { app } = await createTestApp({ plugins: container => [...minimalPlugins(container), corsPlugin({ origin: [ORIGIN], credentials: true })] });
  app.get('/stream', async (_request, reply) => {
    reply.headers({ 'x-custom': 'kept', 'content-type': 'text/html', 'content-length': '5' });
    reply.header('set-cookie', ['a=1', 'b=2']);
    const stream = openSseReply(reply, { heartbeatMs: 0, headers: { 'X-Option': 'yes' } });
    stream.comment('open');
    stream.close();
  });
  app.addHook('onRequest', async request => {
    request.authenticationSession = { sessionToken: 't' } as typeof request.authenticationSession;
  });
  const signal = AbortSignal.abort();
  await app.register(serverFeedRoutes({ policy: false, heartbeatMs: 0, signal, resolveFeed: () => new ServerFeed() }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  close = () => app.close();

  return await new Promise((resolve, reject) => {
    const port = (app.server.address() as AddressInfo).port;
    http
      .get({ host: '127.0.0.1', port, path, headers: { origin: ORIGIN }, agent: false }, response => {
        response.resume();
        resolve(response.headers);
      })
      .on('error', reject);
  });
};

describe('reply headers on a hijacked SSE reply', () => {
  it('sends the headers hooks and the handler had set, under those of the stream', async () => {
    const headers = await headersOf('/stream');

    expect(headers).toMatchObject({
      'access-control-allow-origin': ORIGIN,
      'access-control-allow-credentials': 'true',
      'x-custom': 'kept',
      'set-cookie': ['a=1', 'b=2'],
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      'x-option': 'yes',
    });
    expect(headers['content-length']).toBeUndefined();
    expect(headers.vary).toContain('Origin');
  });

  it('sends them on the server feed too', async () => {
    const headers = await headersOf('/server/feed');

    expect(headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(headers['content-type']).toBe('text/event-stream');
  });
});
