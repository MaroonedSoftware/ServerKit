import type { AddressInfo } from 'node:net';
import http from 'node:http';
import type Koa from 'koa';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerKitServerBuilder, type ServerKitKoaOptions } from '../src/serverkit.server.builder.js';

/** Which address `ctx.ip` reports for a request that carries forwarded headers. */

let server: http.Server | undefined;

afterEach(async () => {
  await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

const ipFor = async (options: ServerKitKoaOptions | undefined, headers: Record<string, string>): Promise<string> => {
  const app = (new ServerKitServerBuilder(options) as unknown as { server: Koa }).server;
  app.use(ctx => {
    ctx.body = ctx.ip;
  });
  server = http.createServer(app.callback()).listen(0, '127.0.0.1');
  await new Promise(resolve => server!.once('listening', resolve));
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { headers });
  return await response.text();
};

describe('ServerKitServerBuilder proxy options', () => {
  // The proxy appended the last entry; the caller sent the one before it.
  const forwarded = { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' };

  it('ignores forwarded headers by default', async () => {
    expect(await ipFor(undefined, forwarded)).toBe('127.0.0.1');
  });

  it('takes the entry the nearest proxy added with proxy: true, not one the caller sent', async () => {
    expect(await ipFor({ proxy: true }, forwarded)).toBe('203.0.113.7');
  });

  it('counts back maxIpsCount proxies', async () => {
    const headers = { 'x-forwarded-for': '6.6.6.6, 203.0.113.7, 10.0.0.2' };
    expect(await ipFor({ proxy: true, maxIpsCount: 2 }, headers)).toBe('203.0.113.7');
  });

  it('reads the first entry with maxIpsCount: 0', async () => {
    expect(await ipFor({ proxy: true, maxIpsCount: 0 }, { 'x-forwarded-for': '203.0.113.7, 10.0.0.2' })).toBe('203.0.113.7');
  });

  it('reads the address from proxyIpHeader', async () => {
    expect(await ipFor({ proxy: true, proxyIpHeader: 'x-client-ip' }, { ...forwarded, 'x-client-ip': '198.51.100.4' })).toBe('198.51.100.4');
  });
});
