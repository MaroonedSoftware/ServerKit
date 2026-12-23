import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { type IncomingMessage, type Server, createServer } from 'node:http';
import { type AddressInfo, type Socket, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_FIELDS_SIZE, MultipartBody } from '../src/multipart.body.js';
import type { FileHandler, MultipartLimits } from '../src/types.js';

/**
 * Bodies that go wrong part-way, over a real socket. A stream error nobody handles is an
 * uncaught exception, which vitest reports as a failed run even when every assertion passes.
 */
describe('MultipartBody (failing uploads)', () => {
  let server: Server;
  let port: number;
  let dir: string;
  let run: (req: IncomingMessage) => Promise<unknown>;
  let outcome: Promise<unknown>;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'multipart.test.'));
    let settle: (value: unknown) => void;
    outcome = new Promise(resolve => (settle = resolve));
    server = createServer((req, res) => {
      run(req).then(
        value => {
          settle(value);
          res.end('ok');
        },
        error => {
          settle(error);
          res.statusCode = error.statusCode ?? 500;
          res.end();
        },
      );
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  /** Send a body, declaring `length` bytes so the request can be left unfinished. */
  const send = (body: string | Buffer, { length = Buffer.byteLength(body), contentType = 'multipart/form-data; boundary=B' } = {}) => {
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => {});
    sockets.push(socket);
    socket.write(`POST / HTTP/1.1\r\nHost: x\r\nContent-Type: ${contentType}\r\nContent-Length: ${length}\r\n\r\n`);
    socket.write(body);
    return socket;
  };

  const part = (content: string) => `--B\r\nContent-Disposition: form-data; name="f"; filename="a"\r\n\r\n${content}`;
  const field = (name: string, value: string) => `--B\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;

  const parseWith = (handler: FileHandler, limits?: MultipartLimits) => {
    run = req => new MultipartBody(req).parse(handler, limits);
  };

  describe('a complete request whose last part is never closed', () => {
    const consumers: Record<string, (stream: Readable) => Promise<void>> = {
      'pipes only after awaiting something else': async stream => {
        await sleep(20);
        await pipeline(stream, createWriteStream(join(dir, 'late')));
      },
      'discards the file with resume()': async stream => {
        stream.resume();
      },
      'rejects before touching the stream': async () => {
        await sleep(20);
        throw new Error('not wanted');
      },
      'pipes straight away': stream => pipeline(stream, createWriteStream(join(dir, 'now'))),
    };

    it.each(Object.entries(consumers))('is a 400 when the handler %s', async (_name, consume) => {
      parseWith((_field, stream) => consume(stream));
      send(part('hello'));
      expect(await outcome).toMatchObject({ statusCode: 400, internalDetails: { reason: 'malformed multipart body' } });
      // Outlive the slow handlers, whose own rejection arrives after the parse settled.
      await sleep(40);
    });
  });

  describe('handlers still piping when the parse fails', () => {
    let handler: Promise<unknown>;
    let started: Promise<void>;

    beforeEach(() => {
      let begin: () => void;
      started = new Promise(resolve => (begin = resolve));
      handler = new Promise(settle => {
        parseWith(
          async (_field, stream) => {
            begin();
            const path = join(dir, 'partial');
            try {
              await pipeline(stream, createWriteStream(path));
              settle('completed');
            } catch (error) {
              await rm(path, { force: true });
              settle(error);
              throw error;
            }
          },
          { fileSize: 1000 },
        );
      });
    });

    it('are released, and can clean up, when the client disconnects', async () => {
      const socket = send(part('x'.repeat(100)), { length: 10_000 });
      await started;
      socket.destroy();
      expect(await outcome).toMatchObject({ statusCode: 400 });
      expect(await handler).toMatchObject({ statusCode: 400 });
      expect(await readdir(dir)).toEqual([]);
    });

    it('are released when the file is over the size limit', async () => {
      send(`${part('x'.repeat(5000))}\r\n--B--\r\n`);
      expect(await outcome).toMatchObject({ statusCode: 413 });
      expect(await handler).toMatchObject({ statusCode: 413 });
      expect(await readdir(dir)).toEqual([]);
    });
  });

  describe('total field size', () => {
    const megabyte = 'v'.repeat(1024 * 1024 - 1);
    const fields = (count: number) => `${Array.from({ length: count }, (_, i) => field(`f${i}`, megabyte)).join('')}--B--\r\n`;
    const ignore: FileHandler = async () => {};

    it('is capped by default', async () => {
      parseWith(ignore);
      send(fields(12));
      expect(await outcome).toMatchObject({ statusCode: 413, internalDetails: { reason: 'Reached total field size limit' } });
    });

    it('is capped when the instance sets other limits', async () => {
      run = req => new MultipartBody(req, { files: 1 }).parse(ignore);
      send(fields(12));
      expect(await outcome).toMatchObject({ statusCode: 413 });
    });

    it('can be raised, and accepts anything under it', async () => {
      parseWith(ignore, { fieldsSize: MAX_FIELDS_SIZE * 2 });
      send(fields(12));
      expect(await outcome).toHaveProperty('size', 12);
    });
  });

  it('is a 400 when the content type has no boundary', async () => {
    parseWith(async () => {});
    send('x', { contentType: 'multipart/form-data' });
    expect(await outcome).toMatchObject({ statusCode: 400 });
  });
});
