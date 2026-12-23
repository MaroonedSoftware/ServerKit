import { Logger } from '@maroonedsoftware/logger';
import type { SlackCommandPayload } from '../slack.command.handler.js';
import { SlackError } from '../slack.error.js';
import type { SlackEventCallback } from '../slack.event.handler.js';
import type { SlackInteractionPayload } from '../slack.interaction.handler.js';
import type { SocketConnect, SocketLike } from '../slack.socket.js';
import { closeQuietly, openSocket } from '../slack.socket.opener.js';

/** Default first reconnect delay (ms) after an unexpected close. */
export const SOCKET_MODE_DEFAULT_BACKOFF_INITIAL_MS = 1_000;
/** Default ceiling (ms) the reconnect delay doubles up to. */
export const SOCKET_MODE_DEFAULT_BACKOFF_MAX_MS = 30_000;
/** Default time (ms) allowed for a socket to open, and then for its `hello`. */
export const SOCKET_MODE_DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
/** Default time (ms) without a ping or a frame before a connection counts as dead. */
export const SOCKET_MODE_DEFAULT_PING_TIMEOUT_MS = 30_000;

/** How long (ms) past the lifetime Slack announced to wait for its `disconnect` before refreshing anyway. */
const LIFETIME_GRACE_MS = 60_000;
/** The longest delay `setTimeout` honours. A longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Envelope metadata handed to every Socket Mode handler alongside the payload. */
export type SocketModeEnvelopeMeta = {
  /** The envelope id, already acknowledged by the time a handler runs. */
  envelopeId: string;
  /** How many times Slack has sent this envelope before (Events API only). */
  retryAttempt?: number;
  /** Why Slack is retrying (Events API only). */
  retryReason?: string;
};

/**
 * Handlers for the three Socket Mode payload types. Each runs **after** the envelope has been
 * acknowledged, so a slow handler never misses Slack's 3-second window, and none can shape the ack:
 * reply through the payload's `response_url` or the Web API instead. A handler that throws or
 * rejects is logged and does not stop the client.
 */
export type SocketModeHandlers = {
  /** An Events API delivery (`event_callback`). */
  onEventsApi?: (payload: SlackEventCallback, meta: SocketModeEnvelopeMeta) => unknown;
  /** A slash command. */
  onSlashCommand?: (payload: SlackCommandPayload, meta: SocketModeEnvelopeMeta) => unknown;
  /** An interactive payload (`block_actions`, `view_submission`, `shortcut`, …). */
  onInteractive?: (payload: SlackInteractionPayload, meta: SocketModeEnvelopeMeta) => unknown;
};

/** Options for {@link SocketModeClient}. */
export type SocketModeClientOptions = {
  /** Returns a fresh, single-use WebSocket URL. Normally `() => slackClient.openSocketModeUrl()`. */
  openUrl: () => Promise<string>;
  /** Opens the caller's socket to a URL `openUrl` returned. */
  connect: SocketConnect;
  /** Where each payload type goes. */
  handlers: SocketModeHandlers;
  logger: Logger;
  /** Called once when the client stops for good on its own, e.g. Slack disabling the link. */
  onError?: (error: SlackError) => void;
  /** Reconnect backoff after an unexpected close: `initialMs` doubling up to `maxMs`. */
  backoff?: { initialMs?: number; maxMs?: number };
  /**
   * How long `openUrl` and `connect` together may take, and then how long to wait for `hello`,
   * before giving up on the connection and trying another. Defaults to 30 seconds.
   */
  connectTimeoutMs?: number;
  /**
   * How long a connection may go without a ping or a frame before it is replaced. Applies from the
   * first ping, so only to a socket that implements `onPing`. Defaults to 30 seconds.
   */
  pingTimeoutMs?: number;
};

type SocketModeFrame = {
  type?: string;
  envelope_id?: string;
  payload?: unknown;
  reason?: string;
  retry_attempt?: number;
  retry_reason?: string;
  /** On `hello`: how many seconds Slack expects to keep the connection. */
  debug_info?: { approximate_connection_time?: number };
};

/**
 * A Slack Socket Mode client over a socket the caller supplies. It never opens a connection of its
 * own: `openUrl` fetches the URL (through whatever `fetch` the caller configured), and `connect`
 * opens the socket.
 *
 * - Every envelope is acknowledged with `{ envelope_id }` the moment it arrives, before its handler
 *   runs.
 * - `hello` marks the client ready.
 * - `disconnect` with `refresh_requested` or `warning` opens a fresh URL and moves over to it before
 *   closing the old socket. `link_disabled` stops the client and reports through `onError`.
 * - Any other close reconnects with exponential backoff, until {@link stop}.
 * - A connection that never says `hello`, or whose pings stop, is dropped and reconnected. Without
 *   `onPing` on the socket, one that dies silently is only replaced once it outlives the lifetime
 *   Slack announced in `hello`, which is hours.
 *
 * @example
 * ```ts
 * const socketMode = new SocketModeClient({
 *   openUrl: () => slack.openSocketModeUrl(),
 *   connect: url => host.socket(url),
 *   handlers: { onSlashCommand: payload => slack.postWebhook({ text: 'on it' }, payload.response_url) },
 *   logger,
 * });
 * await socketMode.start();
 * ```
 */
export class SocketModeClient {
  private socket?: SocketLike;
  /** Bumped for every socket, so events from a socket already replaced are ignored. */
  private generation = 0;
  private attempts = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  /** Waits for `hello`, and after it for the announced lifetime to run out. */
  private lifetimeTimer?: ReturnType<typeof setTimeout>;
  /** Runs from the first ping, and restarts on every ping or frame. */
  private pingTimer?: ReturnType<typeof setTimeout>;
  /** The connection attempt in flight. There is never more than one. */
  private opening?: AbortController;
  private stopped = true;
  private ready = false;

  constructor(private readonly options: SocketModeClientOptions) {}

  /** Whether the current connection has received `hello`. */
  get isReady(): boolean {
    return this.ready;
  }

  /**
   * Opens the first connection. Resolves once the socket is open, not on `hello`.
   *
   * @throws Whatever `openUrl` or `connect` throws for that first attempt, so a bad token or a
   *   refused host surfaces to the caller. Later reconnects retry with backoff instead.
   */
  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempts = 0;
    try {
      await this.open();
    } catch (error) {
      this.stopped = true;
      throw error;
    }
  }

  /**
   * Closes the connection and cancels any attempt in flight or pending. It never reconnects after
   * this, until the next {@link start}.
   */
  stop(): void {
    this.stopped = true;
    this.opening?.abort();
    this.opening = undefined;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.dropSocket('stopped');
  }

  /** Lets go of the current socket, so nothing it does later counts, and closes it. */
  private dropSocket(reason: string): void {
    this.clearLiveness();
    this.ready = false;
    this.generation++;
    const socket = this.socket;
    this.socket = undefined;
    if (socket) closeQuietly(socket, 1000, reason);
  }

  /** Opens a fresh URL and socket, and makes it current. Any previous socket is closed after. */
  private async open(): Promise<void> {
    const opening = new AbortController();
    this.opening = opening;
    let socket: SocketLike | undefined;
    try {
      socket = await openSocket({
        url: this.options.openUrl,
        connect: this.options.connect,
        timeoutMs: this.connectTimeoutMs,
        signal: opening.signal,
      });
    } catch (error) {
      // A failure that lands after `stop` must not touch a client that may have started again.
      if (opening.signal.aborted) return;
      this.opening = undefined;
      throw error;
    }
    if (!socket) return;
    if (opening.signal.aborted) {
      closeQuietly(socket, 1000, 'stopped');
      return;
    }
    this.opening = undefined;

    const generation = ++this.generation;
    const previous = this.socket;
    this.socket = socket;
    this.ready = false;
    // A refresh can land while a close-triggered reconnect is pending; this socket supersedes it.
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.clearLiveness();
    this.lifetimeTimer = setTimeout(() => this.onDead('no hello'), this.connectTimeoutMs);
    socket.onMessage(text => {
      if (generation !== this.generation) return;
      if (this.pingTimer) this.restartPingTimer();
      this.onFrame(socket, text);
    });
    socket.onPing?.(() => {
      if (generation === this.generation) this.restartPingTimer();
    });
    socket.onClose((code, reason) => {
      if (generation === this.generation) this.onClose(code, reason);
    });
    if (previous) closeQuietly(previous, 1000, 'replaced');
  }

  private onFrame(socket: SocketLike, text: string): void {
    const frame = parseFrame(text);
    if (!frame) {
      this.options.logger.warn('Slack Socket Mode frame is not a JSON object', { length: text.length });
      return;
    }

    // Ack first, whatever the envelope holds, so no handler can make Slack wait.
    if (frame.envelope_id) {
      try {
        socket.send(JSON.stringify({ envelope_id: frame.envelope_id }));
      } catch (error) {
        // Slack delivers an envelope it saw no ack for again, so running the handler would repeat it.
        this.options.logger.warn('Slack Socket Mode ack could not be sent', { envelopeId: frame.envelope_id, error });
        this.onDead('send failed');
        return;
      }
    }

    switch (frame.type) {
      case 'hello':
        this.ready = true;
        this.attempts = 0;
        this.onHello(frame.debug_info?.approximate_connection_time);
        this.options.logger.info('Slack Socket Mode connected');
        return;
      case 'disconnect':
        this.onDisconnect(frame.reason);
        return;
      case 'events_api':
        this.dispatch(this.options.handlers.onEventsApi, frame);
        return;
      case 'slash_commands':
        this.dispatch(this.options.handlers.onSlashCommand, frame);
        return;
      case 'interactive':
        this.dispatch(this.options.handlers.onInteractive, frame);
        return;
      default:
        this.options.logger.debug('Slack Socket Mode frame ignored', { type: frame.type });
    }
  }

  private dispatch<T>(handler: ((payload: T, meta: SocketModeEnvelopeMeta) => unknown) | undefined, frame: SocketModeFrame): void {
    if (!handler || !frame.envelope_id) {
      this.options.logger.debug('Slack Socket Mode envelope has no handler', { type: frame.type });
      return;
    }
    const meta: SocketModeEnvelopeMeta = {
      envelopeId: frame.envelope_id,
      ...(frame.retry_attempt !== undefined ? { retryAttempt: frame.retry_attempt } : {}),
      ...(frame.retry_reason !== undefined ? { retryReason: frame.retry_reason } : {}),
    };
    // Run on a later microtask, so the ack above is always on the wire first.
    Promise.resolve()
      .then(() => handler(frame.payload as T, meta))
      .catch((error: unknown) => {
        this.options.logger.error('Slack Socket Mode handler failed', { type: frame.type, envelopeId: frame.envelope_id, error });
      });
  }

  private onDisconnect(reason: string | undefined): void {
    if (reason === 'link_disabled') {
      this.fail(new SlackError('Slack disabled the Socket Mode link').withInternalDetails({ reason }));
      return;
    }
    this.options.logger.info('Slack Socket Mode asked to reconnect', { reason });
    this.reopen();
  }

  /** Ends the wait for `hello`, and plans for a connection that outlives its announced lifetime unannounced. */
  private onHello(lifetimeSeconds: number | undefined): void {
    clearTimeout(this.lifetimeTimer);
    this.lifetimeTimer = undefined;
    if (typeof lifetimeSeconds !== 'number' || !(lifetimeSeconds > 0)) return;
    this.lifetimeTimer = setTimeout(
      () => {
        this.options.logger.info('Slack Socket Mode connection outlived its lifetime; refreshing');
        this.reopen();
      },
      Math.min(lifetimeSeconds * 1_000 + LIFETIME_GRACE_MS, MAX_TIMER_MS),
    );
  }

  private restartPingTimer(): void {
    clearTimeout(this.pingTimer);
    this.pingTimer = setTimeout(() => this.onDead('no ping'), this.options.pingTimeoutMs ?? SOCKET_MODE_DEFAULT_PING_TIMEOUT_MS);
  }

  /** Gives up on a connection that is open in name only, and reconnects with backoff. */
  private onDead(reason: string): void {
    this.options.logger.warn('Slack Socket Mode connection is dead; reconnecting', { reason });
    this.dropSocket(reason);
    this.scheduleReconnect();
  }

  private onClose(code: number | undefined, reason: string | undefined): void {
    if (this.stopped) return;
    this.clearLiveness();
    this.ready = false;
    this.socket = undefined;
    this.options.logger.warn('Slack Socket Mode connection closed', { code, reason });
    this.scheduleReconnect();
  }

  /** Opens a new connection now, backing off if it fails, unless one is already being opened. */
  private reopen(): void {
    if (this.stopped || this.opening) return;
    this.open().catch((error: unknown) => {
      this.options.logger.warn('Slack Socket Mode reconnect failed; backing off', { error });
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    // An attempt in flight either succeeds or schedules the next one itself.
    if (this.stopped || this.reconnectTimer || this.opening) return;
    const initial = this.options.backoff?.initialMs ?? SOCKET_MODE_DEFAULT_BACKOFF_INITIAL_MS;
    const max = this.options.backoff?.maxMs ?? SOCKET_MODE_DEFAULT_BACKOFF_MAX_MS;
    const delay = Math.min(initial * 2 ** this.attempts, max);
    this.attempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.reopen();
    }, delay);
  }

  private get connectTimeoutMs(): number {
    return this.options.connectTimeoutMs ?? SOCKET_MODE_DEFAULT_CONNECT_TIMEOUT_MS;
  }

  private clearLiveness(): void {
    clearTimeout(this.lifetimeTimer);
    this.lifetimeTimer = undefined;
    clearTimeout(this.pingTimer);
    this.pingTimer = undefined;
  }

  private fail(error: SlackError): void {
    this.options.logger.error(error.message, error.internalDetails);
    this.stop();
    this.options.onError?.(error);
  }
}

const parseFrame = (text: string): SocketModeFrame | undefined => {
  try {
    const frame: unknown = JSON.parse(text);
    return typeof frame === 'object' && frame !== null ? frame : undefined;
  } catch {
    return undefined;
  }
};
