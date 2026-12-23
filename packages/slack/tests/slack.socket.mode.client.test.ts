import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SocketModeClient, type SocketModeHandlers } from '../src/client/slack.socket.mode.client.js';
import { SlackError } from '../src/slack.error.js';
import type { SocketLike } from '../src/slack.socket.js';
import { makeLogger } from './helpers.js';

/** A socket the test drives by hand: `receive` plays a frame from Slack, `drop` closes it from Slack's side. */
class FakeSocket implements SocketLike {
  readonly sent: string[] = [];
  closed?: { code?: number; reason?: string };
  failSends = false;
  private messageListener?: (text: string) => void;
  private closeListener?: (code?: number, reason?: string) => void;

  constructor(readonly url: string) {}

  send(text: string): void {
    if (this.failSends) throw new Error('socket is not open');
    this.sent.push(text);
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
    this.messageListener?.(typeof frame === 'string' ? frame : JSON.stringify(frame));
  }
  drop(code = 1006): void {
    this.closeListener?.(code, 'gone');
  }
}

/** A socket whose transport also exposes WebSocket pings. */
class PingingSocket extends FakeSocket {
  private pingListener?: () => void;
  onPing(listener: () => void): void {
    this.pingListener = listener;
  }
  ping(): void {
    this.pingListener?.();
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

/** Lets pending promise callbacks (the handler dispatch, an `open`) run. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const setup = (handlers: SocketModeHandlers = {}, onError?: (error: SlackError) => void) => {
  const sockets: FakeSocket[] = [];
  let n = 0;
  const openUrl = vi.fn(async () => `wss://slack.test/link/${++n}`);
  const connect = vi.fn((url: string) => {
    const socket = new FakeSocket(url);
    sockets.push(socket);
    return socket;
  });
  const logger = makeLogger();
  const client = new SocketModeClient({ openUrl, connect, handlers, logger, onError });
  return { client, sockets, openUrl, connect, logger };
};

const envelope = (type: string, payload: unknown, id = 'env-1') => ({ envelope_id: id, type, payload, accepts_response_payload: false });

describe('SocketModeClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens a fresh URL and connects to it on start, and becomes ready on hello', async () => {
    const { client, sockets, openUrl } = setup();

    await client.start();

    expect(openUrl).toHaveBeenCalledOnce();
    expect(sockets[0]!.url).toBe('wss://slack.test/link/1');
    expect(client.isReady).toBe(false);

    sockets[0]!.receive({ type: 'hello', num_connections: 1 });

    expect(client.isReady).toBe(true);
  });

  it('acks an envelope before its handler runs', async () => {
    const order: string[] = [];
    const { client, sockets } = setup({
      onSlashCommand: () => {
        order.push(`handler after ${sockets[0]!.sent.length} ack(s)`);
      },
    });
    await client.start();

    sockets[0]!.receive(envelope('slash_commands', { command: '/deploy', response_url: 'https://hooks.slack.com/x' }, 'env-9'));
    order.push('receive returned');
    await flush();

    expect(sockets[0]!.sent).toEqual([JSON.stringify({ envelope_id: 'env-9' })]);
    expect(order).toEqual(['receive returned', 'handler after 1 ack(s)']);
  });

  it('acks even when the handler never settles', async () => {
    const { client, sockets } = setup({ onEventsApi: () => new Promise(() => {}) });
    await client.start();

    sockets[0]!.receive(envelope('events_api', { type: 'event_callback' }));

    expect(sockets[0]!.sent).toHaveLength(1);
  });

  it('routes each payload type to its handler with the envelope metadata', async () => {
    const onEventsApi = vi.fn();
    const onSlashCommand = vi.fn();
    const onInteractive = vi.fn();
    const { client, sockets } = setup({ onEventsApi, onSlashCommand, onInteractive });
    await client.start();

    const event = { type: 'event_callback', event: { type: 'app_mention' }, event_id: 'Ev1', team_id: 'T1' };
    sockets[0]!.receive({ ...envelope('events_api', event, 'e1'), retry_attempt: 2, retry_reason: 'timeout' });
    sockets[0]!.receive(envelope('slash_commands', { command: '/deploy', response_url: 'https://hooks.slack.com/c' }, 'e2'));
    sockets[0]!.receive(envelope('interactive', { type: 'block_actions', response_url: 'https://hooks.slack.com/i' }, 'e3'));
    await flush();

    expect(onEventsApi).toHaveBeenCalledWith(event, { envelopeId: 'e1', retryAttempt: 2, retryReason: 'timeout' });
    expect(onSlashCommand).toHaveBeenCalledWith({ command: '/deploy', response_url: 'https://hooks.slack.com/c' }, { envelopeId: 'e2' });
    expect(onInteractive).toHaveBeenCalledWith({ type: 'block_actions', response_url: 'https://hooks.slack.com/i' }, { envelopeId: 'e3' });
    expect(sockets[0]!.sent.map(s => JSON.parse(s).envelope_id)).toEqual(['e1', 'e2', 'e3']);
  });

  it('still acks an envelope that has no handler', async () => {
    const { client, sockets } = setup();
    await client.start();

    sockets[0]!.receive(envelope('interactive', { type: 'shortcut' }));

    expect(sockets[0]!.sent).toHaveLength(1);
  });

  it('keeps going after a handler throws or rejects', async () => {
    const onSlashCommand = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('boom');
      })
      .mockRejectedValueOnce(new Error('async boom'))
      .mockResolvedValueOnce(undefined);
    const { client, sockets, logger } = setup({ onSlashCommand });
    await client.start();

    sockets[0]!.receive(envelope('slash_commands', {}, 'a'));
    sockets[0]!.receive(envelope('slash_commands', {}, 'b'));
    sockets[0]!.receive(envelope('slash_commands', {}, 'c'));
    await flush();

    expect(onSlashCommand).toHaveBeenCalledTimes(3);
    expect(sockets[0]!.sent).toHaveLength(3);
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('ignores a frame that is not JSON', async () => {
    const { client, sockets, logger } = setup();
    await client.start();

    sockets[0]!.receive('not json');

    expect(sockets[0]!.sent).toEqual([]);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('moves to a fresh URL on refresh_requested, opening the new socket before closing the old one', async () => {
    const { client, sockets, openUrl } = setup();
    await client.start();
    sockets[0]!.receive({ type: 'hello' });

    sockets[0]!.receive({ type: 'disconnect', reason: 'refresh_requested' });
    await flush();

    expect(openUrl).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.url).toBe('wss://slack.test/link/2');
    expect(sockets[0]!.closed).toEqual({ code: 1000, reason: 'replaced' });
    expect(sockets[1]!.closed).toBeUndefined();
    expect(client.isReady).toBe(false);

    // The old socket's own close does not trigger another reconnect.
    sockets[1]!.receive({ type: 'hello' });
    await vi.runAllTimersAsync();
    expect(openUrl).toHaveBeenCalledTimes(2);
  });

  it('reconnects on a warning disconnect as well', async () => {
    const { client, sockets } = setup();
    await client.start();

    sockets[0]!.receive({ type: 'disconnect', reason: 'warning' });
    await flush();

    expect(sockets).toHaveLength(2);
  });

  it('stops for good and reports through onError when Slack disables the link', async () => {
    const onError = vi.fn();
    const { client, sockets, openUrl } = setup({}, onError);
    await client.start();

    sockets[0]!.receive({ type: 'disconnect', reason: 'link_disabled' });
    await vi.runAllTimersAsync();

    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0]![0]).toBeInstanceOf(SlackError);
    expect(sockets[0]!.closed?.code).toBe(1000);
    expect(openUrl).toHaveBeenCalledOnce();
  });

  it('reconnects with doubling backoff after an unexpected close', async () => {
    const { client, sockets, openUrl } = setup();
    await client.start();

    sockets[0]!.drop();
    await vi.advanceTimersByTimeAsync(999);
    expect(openUrl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(openUrl).toHaveBeenCalledTimes(2);

    sockets[1]!.drop();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(openUrl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(openUrl).toHaveBeenCalledTimes(3);

    // hello resets the backoff.
    sockets[2]!.receive({ type: 'hello' });
    sockets[2]!.drop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(openUrl).toHaveBeenCalledTimes(4);
  });

  it('keeps backing off when a reconnect itself fails', async () => {
    const { client, sockets, openUrl } = setup();
    await client.start();
    openUrl.mockRejectedValueOnce(new Error('network down'));

    sockets[0]!.drop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(openUrl).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(openUrl).toHaveBeenCalledTimes(3);
    expect(sockets).toHaveLength(2);
  });

  it('never reconnects after stop, even when the close arrives later', async () => {
    const { client, sockets, openUrl } = setup();
    await client.start();

    client.stop();
    sockets[0]!.drop();
    await vi.runAllTimersAsync();

    expect(sockets[0]!.closed?.code).toBe(1000);
    expect(openUrl).toHaveBeenCalledOnce();
    expect(client.isReady).toBe(false);
  });

  it('cancels a pending reconnect on stop', async () => {
    const { client, sockets, openUrl } = setup();
    await client.start();

    sockets[0]!.drop();
    client.stop();
    await vi.runAllTimersAsync();

    expect(openUrl).toHaveBeenCalledOnce();
  });

  it('rejects start when the first URL cannot be opened, and can start again', async () => {
    const { client, openUrl } = setup();
    openUrl.mockRejectedValueOnce(new SlackError('no appToken'));

    await expect(client.start()).rejects.toBeInstanceOf(SlackError);
    await expect(client.start()).resolves.toBeUndefined();
    expect(openUrl).toHaveBeenCalledTimes(2);
  });

  it('accepts a connect that answers with a promise', async () => {
    const socket = new FakeSocket('wss://x');
    const client = new SocketModeClient({
      openUrl: async () => 'wss://x',
      connect: async () => socket,
      handlers: {},
      logger: makeLogger(),
    });

    await client.start();
    socket.receive({ type: 'hello' });

    expect(client.isReady).toBe(true);
  });

  describe('stop and start while a connection is opening', () => {
    it('ends up with one socket when stop and start land while openUrl is pending', async () => {
      const { client, sockets, openUrl, connect } = setup();
      const slow = deferred<string>();
      openUrl.mockReturnValueOnce(slow.promise);

      const first = client.start();
      client.stop();
      await client.start();
      slow.resolve('wss://slack.test/stale');
      await first;
      await flush();

      expect(connect).toHaveBeenCalledOnce();
      expect(sockets).toHaveLength(1);
      expect(sockets[0]!.closed).toBeUndefined();
    });

    it('closes the socket of an abandoned start, and ignores what it sends', async () => {
      const onSlashCommand = vi.fn();
      const { client, sockets, connect } = setup({ onSlashCommand });
      const stale = new FakeSocket('wss://stale');
      const slow = deferred<FakeSocket>();
      connect.mockReturnValueOnce(slow.promise as never);

      const first = client.start();
      await flush();
      client.stop();
      await client.start();
      slow.resolve(stale);
      await first;
      await flush();
      stale.receive(envelope('slash_commands', {}));
      await flush();

      expect(stale.closed?.code).toBe(1000);
      expect(onSlashCommand).not.toHaveBeenCalled();
      sockets[0]!.receive({ type: 'hello' });
      expect(client.isReady).toBe(true);
    });

    it('keeps the new run going when the abandoned start fails', async () => {
      const { client, sockets, openUrl } = setup();
      const slow = deferred<string>();
      openUrl.mockReturnValueOnce(slow.promise);

      const first = client.start();
      client.stop();
      await client.start();
      slow.reject(new Error('late failure'));
      await first;

      sockets[0]!.drop();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sockets).toHaveLength(2);
    });

    it('settles a start that stop abandoned, even if connect never answers', async () => {
      const { client, connect } = setup();
      connect.mockReturnValueOnce(new Promise(() => {}) as never);

      const first = client.start();
      await flush();
      client.stop();

      await expect(first).resolves.toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('opens one new connection for two disconnect notices in a row', async () => {
      const { client, sockets, openUrl } = setup();
      await client.start();
      sockets[0]!.receive({ type: 'hello' });

      sockets[0]!.receive({ type: 'disconnect', reason: 'warning' });
      sockets[0]!.receive({ type: 'disconnect', reason: 'refresh_requested' });
      await flush();

      expect(openUrl).toHaveBeenCalledTimes(2);
      expect(sockets).toHaveLength(2);
    });

    it('does not open a second connection when the old socket closes during a refresh', async () => {
      const { client, sockets, openUrl } = setup();
      await client.start();
      sockets[0]!.receive({ type: 'hello' });
      const slow = deferred<string>();
      openUrl.mockReturnValueOnce(slow.promise);

      sockets[0]!.receive({ type: 'disconnect', reason: 'warning' });
      sockets[0]!.drop();
      await vi.advanceTimersByTimeAsync(5_000);
      slow.resolve('wss://slack.test/refreshed');
      await flush();

      expect(openUrl).toHaveBeenCalledTimes(2);
      expect(sockets).toHaveLength(2);
      expect(sockets[1]!.closed).toBeUndefined();
    });
  });

  describe('liveness', () => {
    const helloFor = (seconds: number) => ({ type: 'hello', debug_info: { approximate_connection_time: seconds } });

    it('replaces a connection that never says hello', async () => {
      const { client, sockets } = setup();
      await client.start();

      await vi.advanceTimersByTimeAsync(29_999);
      expect(sockets[0]!.closed).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets[0]!.closed?.code).toBe(1000);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(sockets).toHaveLength(2);
    });

    it('gives up on a reconnect that never opens, and closes its socket if it arrives late', async () => {
      const { client, sockets, connect } = setup();
      await client.start();
      sockets[0]!.receive({ type: 'hello' });
      const late = new FakeSocket('wss://late');
      const slow = deferred<FakeSocket>();
      connect.mockReturnValueOnce(slow.promise as never);

      sockets[0]!.drop();
      await vi.advanceTimersByTimeAsync(1_000 + 30_000 + 2_000);
      expect(sockets).toHaveLength(2);

      slow.resolve(late);
      await flush();
      expect(late.closed?.code).toBe(1000);
      expect(sockets[1]!.closed).toBeUndefined();
    });

    it('rejects start when the first connection does not open in time', async () => {
      const { client, connect } = setup();
      connect.mockReturnValueOnce(new Promise(() => {}) as never);

      const failed = expect(client.start()).rejects.toThrow('30000 ms');
      await vi.advanceTimersByTimeAsync(30_000);
      await failed;

      await expect(client.start()).resolves.toBeUndefined();
    });

    it('replaces a connection whose pings stop, and keeps one that still gets pings or frames', async () => {
      const { client, sockets, connect } = setup();
      const socket = new PingingSocket('wss://pinging');
      connect.mockReturnValueOnce(socket);
      await client.start();
      socket.receive({ type: 'hello' });

      socket.ping();
      await vi.advanceTimersByTimeAsync(20_000);
      socket.ping();
      await vi.advanceTimersByTimeAsync(20_000);
      socket.receive(envelope('events_api', {}));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(socket.closed).toBeUndefined();

      await vi.advanceTimersByTimeAsync(1);
      expect(socket.closed?.code).toBe(1000);
      expect(client.isReady).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sockets).toHaveLength(1); // the replacement; `socket` itself is not in the list
    });

    it('leaves a quiet connection alone when its transport has shown no pings', async () => {
      const { client, sockets, connect } = setup();
      const socket = new PingingSocket('wss://pinging');
      connect.mockReturnValueOnce(socket);
      await client.start();
      socket.receive({ type: 'hello' });

      await vi.advanceTimersByTimeAsync(600_000);

      expect(socket.closed).toBeUndefined();
      expect(sockets).toHaveLength(0);
    });

    it('refreshes a connection that outlives the lifetime Slack announced', async () => {
      const { client, sockets } = setup();
      await client.start();
      sockets[0]!.receive(helloFor(3_600));

      await vi.advanceTimersByTimeAsync(3_659_999);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);

      expect(sockets).toHaveLength(2);
      expect(sockets[0]!.closed).toEqual({ code: 1000, reason: 'replaced' });
    });

    it('leaves no timer behind after stop', async () => {
      const { client, connect } = setup();
      const socket = new PingingSocket('wss://pinging');
      connect.mockReturnValueOnce(socket);
      await client.start();
      socket.receive(helloFor(3_600));
      socket.ping();

      client.stop();

      expect(vi.getTimerCount()).toBe(0);
    });

    it('reconnects, without running the handler, when an ack cannot be sent', async () => {
      const onSlashCommand = vi.fn();
      const { client, sockets } = setup({ onSlashCommand });
      await client.start();
      sockets[0]!.receive({ type: 'hello' });
      sockets[0]!.failSends = true;

      expect(() => sockets[0]!.receive(envelope('slash_commands', {}))).not.toThrow();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(onSlashCommand).not.toHaveBeenCalled();
      expect(sockets).toHaveLength(2);
    });

    it.each(['null', '42', '"text"'])('ignores the frame %s', async text => {
      const { client, sockets, logger } = setup();
      await client.start();

      expect(() => sockets[0]!.receive(text)).not.toThrow();
      expect(logger.warn).toHaveBeenCalled();
    });
  });
});
