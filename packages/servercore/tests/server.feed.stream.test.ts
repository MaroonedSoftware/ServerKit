import { afterEach, describe, it, expect } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ServerFeed } from '@maroonedsoftware/serverfeed';
import { handleServerFeed, serverFeedFilterFromQuery, type ServerFeedContext } from '../src/serverfeed/server.feed.stream.js';
import { fakeRes, fakeSseCtx, type FakeRes } from './sse.response.fake.js';

function fakeCtx(res: FakeRes, query: Record<string, unknown> = {}, lastEventIdHeader = ''): ServerFeedContext {
  return { ...fakeSseCtx(res), query, get: () => lastEventIdHeader };
}

describe('serverFeedFilterFromQuery', () => {
  it('parses comma lists for source and kind, dropping unknown kinds', () => {
    const filter = serverFeedFilterFromQuery({ source: 'render, llm', kind: 'progress,bogus,status', correlationId: 'x', level: 'warn' });
    expect(filter).toEqual({ source: ['render', 'llm'], kind: ['progress', 'status'], correlationId: 'x', level: 'warn' });
  });

  it('ignores an invalid level and takes the first value of an array field', () => {
    const filter = serverFeedFilterFromQuery({ source: ['render', 'llm'], level: 'nope' });
    expect(filter).toEqual({ source: ['render'] });
  });

  it('returns an empty filter for an empty query', () => {
    expect(serverFeedFilterFromQuery({})).toEqual({});
  });
});

describe('handleServerFeed', () => {
  it('replays the backlog then streams live events, honoring the filter', () => {
    const bus = new ServerFeed();
    bus.status('render', 'a', 'r1');
    const res = fakeRes();

    handleServerFeed(fakeCtx(res, { source: 'render' }), bus, { heartbeatMs: 0 });

    expect(res.headers?.['Content-Type']).toBe('text/event-stream');
    expect(res.written.some(c => c.includes('"message":"r1"'))).toBe(true);

    bus.status('render', 'a', 'r2');
    bus.status('llm', 'b', 'l1');
    expect(res.written.some(c => c.includes('"message":"r2"'))).toBe(true);
    expect(res.written.some(c => c.includes('"message":"l1"'))).toBe(false);
  });

  it('frames bus events under the feed event name, with the id as the resume key', () => {
    const bus = new ServerFeed();
    const res = fakeRes();
    handleServerFeed(fakeCtx(res), bus, { heartbeatMs: 0 });

    const event = bus.status('render', 'a', 'hi');
    expect(res.written[0]?.startsWith(`id: ${event.id}\nevent: server.feed\ndata: {`)).toBe(true);
  });

  it('resumes from Last-Event-ID and emits a resync event past the buffer floor', () => {
    const bus = new ServerFeed({ bufferSize: 3 });
    for (let i = 1; i <= 5; i++) bus.status('render', 'a', `m${i}`); // retains ids 3..5
    const res = fakeRes();

    handleServerFeed(fakeCtx(res, {}, '1'), bus, { heartbeatMs: 0 });

    expect(res.written[0]).toBe('event: resync\ndata: {}\n\n');
    expect(res.written.slice(1).map(c => c.match(/"id":(\d+)/)?.[1])).toEqual(['3', '4', '5']);
  });

  it('falls back to the lastEventId query value when the header is absent', () => {
    const bus = new ServerFeed();
    for (let i = 1; i <= 3; i++) bus.status('render', 'a', `m${i}`);
    const res = fakeRes();

    handleServerFeed(fakeCtx(res, { lastEventId: '2' }), bus, { heartbeatMs: 0 });

    expect(res.written.map(c => c.match(/"id":(\d+)/)?.[1])).toEqual(['3']);
  });

  it('unsubscribes from the bus when the socket closes', () => {
    const bus = new ServerFeed();
    const res = fakeRes();
    handleServerFeed(fakeCtx(res), bus, { heartbeatMs: 0 });

    res.emit('close');
    expect(res.ended).toBe(true);

    const before = res.written.length;
    bus.status('render', 'a', 'after-close');
    expect(res.written.length).toBe(before);
  });

  it('unsubscribes when backpressure closes the stream during the replay', () => {
    const bus = new ServerFeed();
    bus.status('render', 'a', 'backlog');
    const res = fakeRes();
    res.blocked = true;
    res.writableLength = 2_000_000;

    handleServerFeed(fakeCtx(res), bus, { heartbeatMs: 0, maxBufferedBytes: 1_000_000 });
    expect(res.destroyed).toBe(true);

    const before = res.written.length;
    bus.status('render', 'a', 'after-drop');
    expect(res.written.length).toBe(before);
  });

  it('runs the hijack hook of a non-Koa context before writing', () => {
    const bus = new ServerFeed();
    const res = fakeRes();
    const order: string[] = [];
    const original = res.writeHead.bind(res);
    res.writeHead = (status, headers) => {
      order.push('writeHead');
      original(status, headers);
    };

    handleServerFeed({ ...fakeCtx(res), hijack: () => order.push('hijack') }, bus, { heartbeatMs: 0 });

    expect(order).toEqual(['hijack', 'writeHead']);
  });
});

/** The bus event ids in a run of frames, in the order they were sent. */
const idsOf = (written: readonly string[]) => written.flatMap(chunk => chunk.match(/^id: (\d+)/)?.[1] ?? []).map(Number);

describe('handleServerFeed replay to a slow client', () => {
  it('waits for the socket to drain, then goes on from where it stopped', () => {
    const bus = new ServerFeed();
    for (let i = 1; i <= 3; i++) bus.status('render', 'a', `m${i}`);
    const res = fakeRes();
    res.blocked = true;
    handleServerFeed(fakeCtx(res), bus, { heartbeatMs: 0 });
    expect(idsOf(res.written)).toEqual([1]);

    res.emit('drain');
    expect(idsOf(res.written)).toEqual([1, 2]);

    res.blocked = false;
    res.emit('drain');
    expect(idsOf(res.written)).toEqual([1, 2, 3]);
  });

  it('sends events published during the replay once, in order, then goes live', () => {
    const bus = new ServerFeed();
    for (let i = 1; i <= 2; i++) bus.status('render', 'a', `m${i}`);
    const res = fakeRes();
    res.blocked = true;
    handleServerFeed(fakeCtx(res), bus, { heartbeatMs: 0 });
    bus.status('render', 'a', 'm3');
    expect(idsOf(res.written)).toEqual([1]);

    res.blocked = false;
    res.emit('drain');
    expect(idsOf(res.written)).toEqual([1, 2, 3]);

    bus.status('render', 'a', 'm4');
    res.emit('drain'); // a later drain must not replay or subscribe again
    bus.status('render', 'a', 'm5');
    expect(idsOf(res.written)).toEqual([1, 2, 3, 4, 5]);
  });

  it('sends a resync when events were evicted before the client could be sent them', () => {
    const bus = new ServerFeed({ bufferSize: 2 });
    bus.status('render', 'a', 'm1');
    const res = fakeRes();
    res.blocked = true;
    handleServerFeed(fakeCtx(res), bus, { heartbeatMs: 0 });
    for (let i = 2; i <= 5; i++) bus.status('render', 'a', `m${i}`); // retains ids 4..5

    res.blocked = false;
    res.emit('drain');
    expect(res.written[1]).toBe('event: resync\ndata: {}\n\n');
    expect(idsOf(res.written)).toEqual([1, 4, 5]);
  });

  it('does not call the eviction of events it had already skipped a gap', () => {
    const bus = new ServerFeed({ bufferSize: 3 });
    bus.status('render', 'a', 'm1');
    bus.status('llm', 'b', 'other');
    bus.status('llm', 'b', 'other');
    const res = fakeRes();
    res.blocked = true;
    handleServerFeed(fakeCtx(res, { source: 'render' }), bus, { heartbeatMs: 0 });
    for (let i = 4; i <= 6; i++) bus.status('render', 'a', `m${i}`); // retains ids 4..6

    res.blocked = false;
    res.emit('drain');
    expect(res.written.some(chunk => chunk.includes('resync'))).toBe(false);
    expect(idsOf(res.written)).toEqual([1, 4, 5, 6]);
  });

  it('never subscribes a client that disconnects during the replay', () => {
    const bus = new ServerFeed();
    bus.status('render', 'a', 'm1');
    const res = fakeRes();
    res.blocked = true;
    handleServerFeed(fakeCtx(res), bus, { heartbeatMs: 0 });
    res.emit('close');
    res.emit('drain');

    bus.status('render', 'a', 'm2');
    expect(idsOf(res.written)).toEqual([1]);
  });
});

describe('handleServerFeed with an event that cannot be JSON-encoded', () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;

  it.each([
    ['a circular reference', circular],
    ['a BigInt', { size: 1n }],
  ])('replays %s as a placeholder, keeps the rest of the event, and still goes live', (_name, data) => {
    const bus = new ServerFeed();
    bus.status('render', 'a', 'before');
    bus.log('warn', 'log', 'oops', data);
    const res = fakeRes();
    handleServerFeed(fakeCtx(res), bus, { heartbeatMs: 0 });

    bus.log('warn', 'log', 'oops again', data);
    bus.status('render', 'a', 'after');

    const sent = res.written.map(chunk => JSON.parse(chunk.split('data: ')[1] ?? '') as Record<string, unknown>);
    expect(sent.map(event => event.message)).toEqual(['before', 'oops', 'oops again', 'after']);
    expect(sent[1]).toMatchObject({ id: 2, level: 'warn', data: { unserializable: true } });
    expect(sent[2]).toMatchObject({ id: 3, level: 'warn', data: { unserializable: true } });
  });
});

describe('handleServerFeed over a real socket', () => {
  let server: http.Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = undefined;
  });

  /** Connects a client and resolves with the event ids it read, once `last` has arrived. */
  const readUntil = async (bus: ServerFeed, last: number): Promise<number[]> => {
    server = http.createServer((req, res) => handleServerFeed({ res, query: {}, get: () => '' }, bus, { heartbeatMs: 0 }));
    await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return new Promise((resolve, reject) => {
      http
        .get({ port, host: '127.0.0.1' }, response => {
          // Reads line by line: rescanning everything received so far on each chunk is slow enough on
          // a busy machine to hit the test timeout.
          const ids: number[] = [];
          let partial = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            if (!chunk.includes('\n')) {
              partial += chunk;
              return;
            }
            const lines = (partial + chunk).split('\n');
            partial = lines.pop() ?? '';
            for (const line of lines) {
              if (line.startsWith('id: ')) ids.push(Number(line.slice(4)));
              // A blank line ends an event.
              else if (line === '' && ids.at(-1) === last) resolve(ids);
            }
          });
          response.on('error', reject);
          response.on('end', () => reject(new Error('stream ended early')));
        })
        .on('error', reject);
    });
  };

  it('delivers a backlog larger than maxBufferedBytes in full', async () => {
    const bus = new ServerFeed();
    for (let i = 0; i < 1000; i++) bus.status('render', 'a', 'x'.repeat(3000));
    expect(await readUntil(bus, 1000)).toEqual(Array.from({ length: 1000 }, (_, i) => i + 1));
  });

  it('delivers one event larger than maxBufferedBytes', async () => {
    const bus = new ServerFeed();
    bus.status('render', 'a', 'x'.repeat(3_000_000));
    bus.status('render', 'a', 'next');
    expect(await readUntil(bus, 2)).toEqual([1, 2]);
  });
});
