import type { SocketConnect, SocketLike } from './discord.socket.js';

/** Closes `socket`, ignoring one that throws because it is already closed. */
export const closeQuietly = (socket: SocketLike, code: number, reason: string): void => {
  try {
    socket.close(code, reason);
  } catch {
    // Nothing left to close.
  }
};

/**
 * Gets a URL and opens a socket to it, giving up after `timeoutMs`.
 *
 * Whatever the caller's `url` and `connect` do later, an abandoned attempt leaves nothing behind: a
 * socket that arrives after the timeout or the abort is closed.
 *
 * @returns The socket, or `undefined` once `signal` aborts.
 * @throws Whatever `url` or `connect` throws, or an `Error` on timeout.
 */
export const openSocket = (options: {
  url: () => Promise<string>;
  connect: SocketConnect;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<SocketLike | undefined> =>
  new Promise((resolve, reject) => {
    const { url, connect, timeoutMs, signal } = options;
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      finish();
    };
    const onAbort = () => settle(() => resolve(undefined));
    const timer = setTimeout(() => settle(() => reject(new Error(`No socket opened within ${timeoutMs} ms`))), timeoutMs);
    signal.addEventListener('abort', onAbort);

    const run = async () => {
      const target = await url();
      if (settled) return;
      const socket = await connect(target);
      if (settled) closeQuietly(socket, 1000, 'abandoned');
      else settle(() => resolve(socket));
    };
    run().catch((error: unknown) => settle(() => reject(error as Error)));
  });
