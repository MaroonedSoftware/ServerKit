import { ServerFeed, type ServerFeedEvent, type ServerFeedFilter, type ServerFeedKind, type ServerFeedLevel } from '@maroonedsoftware/serverfeed';
import { openSseStream, type SseContext, type SseStreamOptions } from '../sse/sse.stream.js';
import { firstQueryValue, resolveLastEventId } from '../sse/sse.request.js';
import type { SseFrame } from '../sse/sse.frame.js';

/**
 * The framework-neutral half of a serverfeed SSE endpoint: a Server-Sent Events feed over the
 * realtime server feed bus. The transport (socket takeover, headers, heartbeat, backpressure) is
 * the package's own SSE module; this file only maps between the bus and SSE frames. Each HTTP
 * adapter (`@maroonedsoftware/koa/serverfeed`, `@maroonedsoftware/fastify/serverfeed`) mounts
 * {@link handleServerFeed} on a guarded route.
 *
 * `@maroonedsoftware/serverfeed` is an optional peer of `@maroonedsoftware/servercore`: this
 * module is reachable only via the `@maroonedsoftware/servercore/serverfeed` subpath, so users
 * who never import it don't need the peer installed.
 */

const LEVELS: readonly ServerFeedLevel[] = ['debug', 'info', 'warn', 'error'];
const KINDS: readonly ServerFeedKind[] = ['progress', 'status', 'log', 'error', 'heartbeat'];

/** The SSE event name bus events are published under; namespaced so it cannot collide with another feed multiplexed onto a stream later. */
const SERVER_FEED_EVENT = 'server.feed';

/**
 * The SSE event telling a client its resume point was too old (the events it missed have
 * already been evicted), so it should re-seed current state from the snapshot.
 */
const RESYNC_EVENT = 'resync';

/** The context {@link handleServerFeed} needs: an SSE-capable ctx plus the request inputs. */
export interface ServerFeedContext extends SseContext {
  /** The parsed query string, as the framework exposes it. */
  query: Record<string, unknown>;
  /** Case-insensitive request header accessor returning `''` when absent. */
  get(header: string): string;
}

/** What a field that could not be JSON-encoded is replaced with. */
const UNSERIALIZABLE = { unserializable: true } as const;

/** Whether `JSON.stringify` accepts a value; it throws on a circular reference or a BigInt. */
function isSerializable(value: unknown): boolean {
  try {
    JSON.stringify(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Frame a bus event, using its monotonic id as the `Last-Event-ID` resume key.
 *
 * Producers put arbitrary values in `data` (the logger bridge puts raw log params there), so an
 * event that cannot be JSON-encoded is sent with the offending field replaced by
 * `{ unserializable: true }`. Letting it throw would end the replay of everyone who connects
 * while the event is still in the buffer.
 */
function serverFeedFrame(event: ServerFeedEvent): SseFrame {
  const data = isSerializable(event)
    ? event
    : Object.fromEntries(Object.entries(event).map(([key, value]) => [key, isSerializable(value) ? value : UNSERIALIZABLE]));
  return { id: event.id, event: SERVER_FEED_EVENT, data };
}

/**
 * Build a {@link ServerFeedFilter} from a parsed query object, accepting a
 * `?source=a,b&kind=progress,status&level=warn&correlationId=…` grammar (comma lists for
 * `source`/`kind`, unknown kinds dropped). Zero-dependency — no schema library needed.
 *
 * @param query - The raw query object.
 * @returns The parsed filter; an empty object when nothing usable was supplied.
 */
export function serverFeedFilterFromQuery(query: Record<string, unknown>): ServerFeedFilter {
  const filter: ServerFeedFilter = {};

  const source = firstQueryValue(query.source);
  if (source) {
    const sources = source
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    if (sources.length > 0) filter.source = sources;
  }

  const correlationId = firstQueryValue(query.correlationId);
  if (correlationId) filter.correlationId = correlationId;

  const level = firstQueryValue(query.level);
  if (level && (LEVELS as readonly string[]).includes(level)) filter.level = level as ServerFeedLevel;

  const kind = firstQueryValue(query.kind);
  if (kind) {
    const kinds = kind
      .split(',')
      .map(s => s.trim())
      .filter((k): k is ServerFeedKind => (KINDS as readonly string[]).includes(k));
    if (kinds.length > 0) filter.kind = kinds;
  }

  return filter;
}

/**
 * Open an SSE feed over the server feed bus: replay the backlog from the client's resume point,
 * then stream live matching events until the socket closes.
 *
 * A client whose resume point predates the replay buffer gets a `resync` event first, so it
 * knows to re-seed current state from the snapshot rather than silently missing events. The
 * bus subscription is torn down with the stream.
 *
 * The backlog is sent as fast as the client reads it: when the socket's buffer fills, the replay
 * waits for it to drain, so a backlog of any size arrives. Events published meanwhile stay in the
 * bus's replay buffer and follow in order, and the client is subscribed to live events once it has
 * caught up. If it reads so slowly that the buffer evicts events it has not been sent, it gets a
 * `resync` there too. `maxBufferedBytes` drops a client that falls behind once it is live.
 *
 * @param ctx - The (structural) request context; its `res` is taken over for the stream.
 * @param feed - The bus to stream from.
 * @param options - Heartbeat and backpressure tuning; see {@link SseStreamOptions}.
 */
export function handleServerFeed(ctx: ServerFeedContext, feed: ServerFeed, options: SseStreamOptions = {}): void {
  const filter = serverFeedFilterFromQuery(ctx.query);
  const lastId = resolveLastEventId(ctx.get('Last-Event-ID'), ctx.query.lastEventId);

  const stream = openSseStream(ctx, options);

  let batch: ServerFeedEvent[] = [];
  let next = 0;
  /** Id of the newest event the batches so far have covered, matching the filter or not. */
  let covered = lastId;
  let live = false;

  const replay = (): void => {
    while (!live && !stream.closed) {
      const event = batch[next];
      if (event !== undefined) {
        next++;
        if (!stream.event(serverFeedFrame(event))) return; // resumes on `drain`
        continue;
      }

      const { events, gap } = feed.replaySince(covered, filter);
      if (gap) stream.event({ event: RESYNC_EVENT, data: {} });
      // Advanced past events the filter skips, so evicting those later is not reported as a gap.
      covered = feed.replaySince(covered).events.at(-1)?.id ?? covered;
      batch = events;
      next = 0;

      if (events.length === 0) {
        live = true;
        // Nothing can be published between the empty replay above and this line, so none is missed.
        // If the stream has just closed, `onClose` unsubscribes at once.
        stream.onClose(feed.onEvent(filter, published => void stream.event(serverFeedFrame(published))));
      }
    }
  };

  ctx.res.on('drain', replay);
  replay();
}
