import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GatewayClient, GatewayOpcode } from '../src/gateway/discord.gateway.client.js';
import { Intents } from '../src/gateway/discord.gateway.intents.js';
import { DiscordError } from '../src/discord.error.js';
import type { SocketLike } from '../src/discord.socket.js';
import { makeLogger } from './helpers.js';

/** A socket the test drives by hand: `receive` plays a frame from Discord, `drop` closes it from Discord's side. */
class FakeSocket implements SocketLike {
  readonly sent: Array<{ op: number; d: unknown }> = [];
  closed?: { code?: number; reason?: string };
  failSends = false;
  private messageListener?: (text: string) => void;
  private closeListener?: (code?: number, reason?: string) => void;

  constructor(readonly url: string) {}

  send(text: string): void {
    if (this.failSends) throw new Error('socket is not open');
    this.sent.push(JSON.parse(text) as { op: number; d: unknown });
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.closeListener?.(code, reason);
  }
  onMessage(listener: (text: string) => void): void {
    this.messageListener = listener;
  }
  onClose(listener: (code?: number, reason?: string) => void): void {
    this.closeListener = listener;
  }

  receive(frame: unknown): void {
    this.messageListener?.(JSON.stringify(frame));
  }
  drop(code: number): void {
    this.closeListener?.(code, 'gone');
  }
  ops(): number[] {
    return this.sent.map(f => f.op);
  }
}

/** A promise the test settles by hand. */
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const INTERVAL = 40_000;
const TOKEN = 'bot-secret-token';

const setup = (overrides: { random?: () => number } = {}) => {
  const sockets: FakeSocket[] = [];
  const gatewayUrl = vi.fn(async () => 'wss://gateway.discord.gg');
  const connect = vi.fn((url: string) => {
    const socket = new FakeSocket(url);
    sockets.push(socket);
    return socket;
  });
  const onDispatch = vi.fn();
  const onError = vi.fn();
  const logger = makeLogger();
  const client = new GatewayClient({
    token: TOKEN,
    intents: Intents.GUILDS | Intents.GUILD_MESSAGES,
    gatewayUrl,
    connect,
    onDispatch,
    onError,
    logger,
    random: overrides.random ?? (() => 0.5),
  });
  const last = () => sockets[sockets.length - 1]!;
  return { client, sockets, last, gatewayUrl, connect, onDispatch, onError, logger };
};

const hello = { op: GatewayOpcode.HELLO, d: { heartbeat_interval: INTERVAL } };
const ready = (s = 1) => ({
  op: GatewayOpcode.DISPATCH,
  s,
  t: 'READY',
  d: { session_id: 'sess-1', resume_gateway_url: 'wss://resume.discord.gg', user: { id: 'bot-1', username: 'station' } },
});

/** Starts a client and brings it to READY with sequence 1. */
const connected = async (overrides: { random?: () => number } = {}) => {
  const ctx = setup(overrides);
  await ctx.client.start();
  ctx.last().receive(hello);
  ctx.last().receive(ready());
  return ctx;
};

describe('GatewayClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects with the version and encoding query, then identifies on Hello', async () => {
    const { client, sockets } = setup();
    await client.start();

    expect(sockets[0]!.url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');
    expect(sockets[0]!.sent).toEqual([]);

    sockets[0]!.receive(hello);

    expect(sockets[0]!.sent).toEqual([
      {
        op: GatewayOpcode.IDENTIFY,
        d: { token: TOKEN, intents: (1 << 0) | (1 << 9), properties: expect.objectContaining({ browser: 'serverkit' }) },
      },
    ]);
  });

  it('captures READY, becomes ready, and hands every dispatch to onDispatch', async () => {
    const { client, last, onDispatch } = await connected();
    last().receive({ op: GatewayOpcode.DISPATCH, s: 2, t: 'MESSAGE_CREATE', d: { content: 'hi' } });
    await vi.advanceTimersByTimeAsync(0);

    expect(client.isReady).toBe(true);
    expect(client.user).toEqual({ id: 'bot-1', username: 'station' });
    expect(onDispatch).toHaveBeenCalledWith('READY', expect.objectContaining({ session_id: 'sess-1' }));
    expect(onDispatch).toHaveBeenCalledWith('MESSAGE_CREATE', { content: 'hi' });
  });

  it('keeps going after a dispatch handler throws', async () => {
    const { last, onDispatch, logger } = await connected();
    onDispatch.mockImplementationOnce(() => {
      throw new Error('boom');
    });

    last().receive({ op: GatewayOpcode.DISPATCH, s: 2, t: 'MESSAGE_CREATE', d: {} });
    last().receive({ op: GatewayOpcode.DISPATCH, s: 3, t: 'MESSAGE_CREATE', d: {} });
    await vi.advanceTimersByTimeAsync(0);

    // READY, then both messages: the first handler call threw and the second still ran.
    expect(onDispatch).toHaveBeenCalledTimes(3);
    expect(logger.error).toHaveBeenCalled();
  });

  it('jitters the first heartbeat, then beats on the interval with the last sequence', async () => {
    const { last } = await connected({ random: () => 0.25 });
    const heartbeats = () => last().sent.filter(f => f.op === GatewayOpcode.HEARTBEAT);

    await vi.advanceTimersByTimeAsync(INTERVAL * 0.25 - 1);
    expect(heartbeats()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(heartbeats()).toEqual([{ op: GatewayOpcode.HEARTBEAT, d: 1 }]);

    last().receive({ op: GatewayOpcode.HEARTBEAT_ACK });
    last().receive({ op: GatewayOpcode.DISPATCH, s: 7, t: 'TYPING_START', d: {} });
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(heartbeats()).toEqual([
      { op: GatewayOpcode.HEARTBEAT, d: 1 },
      { op: GatewayOpcode.HEARTBEAT, d: 7 },
    ]);
  });

  it('answers a heartbeat request from Discord at once', async () => {
    const { last } = await connected();

    last().receive({ op: GatewayOpcode.HEARTBEAT });

    expect(last().ops()).toContain(GatewayOpcode.HEARTBEAT);
  });

  it('treats a missed ACK as a zombie: closes resumably and resumes on resume_gateway_url', async () => {
    const { sockets, last, gatewayUrl } = await connected();

    await vi.advanceTimersByTimeAsync(INTERVAL / 2); // first beat, never acked
    await vi.advanceTimersByTimeAsync(INTERVAL); // second beat finds it un-acked
    await vi.advanceTimersByTimeAsync(0);

    expect(sockets[0]!.closed?.code).toBe(4000);
    expect(sockets).toHaveLength(2);
    expect(last().url).toBe('wss://resume.discord.gg/?v=10&encoding=json');
    expect(gatewayUrl).toHaveBeenCalledOnce();

    last().receive(hello);
    expect(last().sent[0]).toEqual({ op: GatewayOpcode.RESUME, d: { token: TOKEN, session_id: 'sess-1', seq: 1 } });
  });

  it('resumes on Reconnect (op 7)', async () => {
    const { sockets, last } = await connected();

    last().receive({ op: GatewayOpcode.RECONNECT });
    await vi.advanceTimersByTimeAsync(0);

    expect(sockets[0]!.closed?.code).toBe(4000);
    expect(last().url).toBe('wss://resume.discord.gg/?v=10&encoding=json');
    last().receive(hello);
    expect(last().sent[0]!.op).toBe(GatewayOpcode.RESUME);
  });

  it('resumes on a resumable Invalid Session (op 9, d: true)', async () => {
    const { sockets, last } = await connected();

    last().receive({ op: GatewayOpcode.INVALID_SESSION, d: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(sockets).toHaveLength(2);
    last().receive(hello);
    expect(last().sent[0]!.op).toBe(GatewayOpcode.RESUME);
  });

  it('identifies afresh, after 1–5 seconds, on a non-resumable Invalid Session (op 9, d: false)', async () => {
    const { sockets, last, gatewayUrl } = await connected({ random: () => 0.5 });

    last().receive({ op: GatewayOpcode.INVALID_SESSION, d: false });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(sockets).toHaveLength(2);
    expect(gatewayUrl).toHaveBeenCalledTimes(2);
    expect(last().url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');
    last().receive(hello);
    expect(last().sent[0]!.op).toBe(GatewayOpcode.IDENTIFY);
  });

  it('stops and reports a disallowed-intents close (4014) without reconnecting', async () => {
    const { client, sockets, last, onError } = await connected();

    last().drop(4014);
    await vi.runAllTimersAsync();

    expect(onError).toHaveBeenCalledOnce();
    const error = onError.mock.calls[0]![0] as DiscordError;
    expect(error).toBeInstanceOf(DiscordError);
    expect(error.message).toContain('disallowed intents');
    expect(error.internalDetails).toMatchObject({ code: 4014 });
    expect(sockets).toHaveLength(1);
    expect(client.isReady).toBe(false);
  });

  it.each([4004, 4010, 4011, 4012, 4013])('treats close code %i as fatal', async code => {
    const { sockets, last, onError } = await connected();

    last().drop(code);
    await vi.runAllTimersAsync();

    expect(onError).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(1);
  });

  it('resumes with backoff after a non-fatal close', async () => {
    const { sockets, last } = await connected();

    last().drop(1006);
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(sockets).toHaveLength(2);
    last().receive(hello);
    expect(last().sent[0]!.op).toBe(GatewayOpcode.RESUME);

    // A second close without READY/RESUMED in between waits longer.
    last().drop(1006);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(3);
  });

  it('identifies afresh after a close that ends the session (4009)', async () => {
    const { last } = await connected();

    last().drop(4009);
    await vi.advanceTimersByTimeAsync(1_000);
    last().receive(hello);

    expect(last().url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');
    expect(last().sent[0]!.op).toBe(GatewayOpcode.IDENTIFY);
  });

  it('stops for good: closes with 1000, stops heartbeating, and never reconnects', async () => {
    const { client, sockets, last } = await connected();
    const sentBefore = last().sent.length;

    client.stop();
    sockets[0]!.drop(1006);
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(sockets[0]!.closed?.code).toBe(1000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.sent).toHaveLength(sentBefore);
    expect(client.isReady).toBe(false);
  });

  it('rejects start when the first connection fails', async () => {
    const { client, gatewayUrl } = setup();
    gatewayUrl.mockRejectedValueOnce(new Error('403'));

    await expect(client.start()).rejects.toThrow('403');
    await expect(client.start()).resolves.toBeUndefined();
  });

  it('never logs the token', async () => {
    const { last, logger } = await connected();
    last().drop(4004);
    await vi.runAllTimersAsync();

    const everything = JSON.stringify(Object.values(logger).map(fn => (fn as ReturnType<typeof vi.fn>).mock.calls));
    expect(everything).not.toContain(TOKEN);
  });

  describe('stop and start while a connection is opening', () => {
    it('ends up with one socket when stop and start land while gatewayUrl is pending', async () => {
      const { client, sockets, gatewayUrl, connect } = setup();
      const slow = deferred<string>();
      gatewayUrl.mockReturnValueOnce(slow.promise);

      const first = client.start();
      client.stop();
      await client.start();
      slow.resolve('wss://stale.discord.gg');
      await first;
      await vi.advanceTimersByTimeAsync(0);

      expect(connect).toHaveBeenCalledOnce();
      expect(sockets[0]!.closed).toBeUndefined();
    });

    it('closes the socket of an abandoned start, and never identifies on it', async () => {
      const { client, sockets, connect } = setup();
      const stale = new FakeSocket('wss://stale');
      const slow = deferred<FakeSocket>();
      connect.mockReturnValueOnce(slow.promise as never);

      const first = client.start();
      await vi.advanceTimersByTimeAsync(0);
      client.stop();
      await client.start();
      slow.resolve(stale);
      await first;
      await vi.advanceTimersByTimeAsync(0);
      stale.receive(hello);

      expect(stale.closed?.code).toBe(1000);
      expect(stale.sent).toEqual([]);
      sockets[0]!.receive(hello);
      expect(sockets[0]!.ops()).toEqual([GatewayOpcode.IDENTIFY]);
    });

    it('keeps the new run going when the abandoned start fails', async () => {
      const { client, sockets, gatewayUrl } = setup();
      const slow = deferred<string>();
      gatewayUrl.mockReturnValueOnce(slow.promise);

      const first = client.start();
      client.stop();
      await client.start();
      slow.reject(new Error('late failure'));
      await first;

      sockets[0]!.drop(1006);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sockets).toHaveLength(2);
    });

    it('settles a start that stop abandoned, even if connect never answers', async () => {
      const { client, connect } = setup();
      connect.mockReturnValueOnce(new Promise(() => {}) as never);

      const first = client.start();
      await vi.advanceTimersByTimeAsync(0);
      client.stop();

      await expect(first).resolves.toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not resume the session stop ended', async () => {
      const { client, last } = await connected();
      client.stop();
      await client.start();

      last().drop(1006); // before Hello, so before any new session
      await vi.advanceTimersByTimeAsync(1_000);
      last().receive(hello);

      expect(last().url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');
      expect(last().sent[0]!.op).toBe(GatewayOpcode.IDENTIFY);
    });
  });

  describe('liveness', () => {
    it('replaces a connection that never says Hello, and resumes', async () => {
      const { sockets, last } = await connected();
      last().receive({ op: GatewayOpcode.RECONNECT });
      await vi.advanceTimersByTimeAsync(0);

      await vi.advanceTimersByTimeAsync(29_999);
      expect(sockets[1]!.closed).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets[1]!.closed?.code).toBe(4000);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(sockets).toHaveLength(3);
      last().receive(hello);
      expect(last().sent[0]!.op).toBe(GatewayOpcode.RESUME);
    });

    it('replaces a connection whose Hello carries no heartbeat interval', async () => {
      const { client, sockets, last } = setup();
      await client.start();
      last().receive({ op: GatewayOpcode.HELLO, d: {} });

      await vi.advanceTimersByTimeAsync(31_000);

      expect(sockets).toHaveLength(2);
    });

    it('gives up on a reconnect that never opens, and closes its socket if it arrives late', async () => {
      const { sockets, last, connect } = await connected();
      const late = new FakeSocket('wss://late');
      const slow = deferred<FakeSocket>();
      connect.mockReturnValueOnce(slow.promise as never);

      last().drop(1006);
      await vi.advanceTimersByTimeAsync(1_000 + 30_000 + 2_000);
      expect(sockets).toHaveLength(2);

      slow.resolve(late);
      await vi.advanceTimersByTimeAsync(0);
      expect(late.closed?.code).toBe(1000);
      expect(sockets[1]!.closed).toBeUndefined();
    });

    it('rejects start when the first connection does not open in time', async () => {
      const { client, gatewayUrl } = setup();
      gatewayUrl.mockReturnValueOnce(new Promise(() => {}));

      const failed = expect(client.start()).rejects.toThrow('30000 ms');
      await vi.advanceTimersByTimeAsync(30_000);
      await failed;

      await expect(client.start()).resolves.toBeUndefined();
    });

    it('identifies on the normal URL once five resumes have failed', async () => {
      const { last, connect } = await connected();
      connect.mockImplementation((url: string) => {
        if (url.includes('resume.discord.gg')) throw new Error('host is gone');
        return new FakeSocket(url);
      });
      const before = connect.mock.calls.length;

      last().drop(1006);
      await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000 + 8_000 + 16_000 + 30_000);

      const urls = connect.mock.calls.slice(before).map(([url]) => new URL(url).host);
      expect(urls).toEqual([...Array.from({ length: 5 }, () => 'resume.discord.gg'), 'gateway.discord.gg']);
      const socket = connect.mock.results.at(-1)!.value as FakeSocket;
      socket.receive(hello);
      expect(socket.sent[0]!.op).toBe(GatewayOpcode.IDENTIFY);
    });

    it.each([
      ['Reconnect', { op: GatewayOpcode.RECONNECT }],
      ['a resumable Invalid Session', { op: GatewayOpcode.INVALID_SESSION, d: true }],
    ])('backs off when %s arrives on a connection that never became ready', async (_name, frame) => {
      const { sockets, last } = await connected();
      last().receive(frame);
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets).toHaveLength(2);

      last().receive(frame);
      await vi.advanceTimersByTimeAsync(999);
      expect(sockets).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(3);
    });

    it('reconnects when a heartbeat cannot be sent', async () => {
      const { sockets, last } = await connected();
      last().failSends = true;

      await vi.advanceTimersByTimeAsync(INTERVAL / 2 + 1_000);

      expect(sockets[0]!.closed?.code).toBe(4000);
      expect(sockets).toHaveLength(2);
    });

    it('leaves no timer behind after stop', async () => {
      const { client } = await connected();
      client.stop();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('ignores a frame that is not an object', async () => {
      const { client, last, logger } = await connected();

      expect(() => last().receive(null)).not.toThrow();

      expect(logger.warn).toHaveBeenCalled();
      expect(client.isReady).toBe(true);
    });
  });
});
