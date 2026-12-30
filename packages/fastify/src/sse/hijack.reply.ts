import type { FastifyReply } from 'fastify';

/**
 * Take a reply over for a stream, keeping the headers already set on it.
 *
 * Fastify writes the headers set through `reply.header` (by `corsPlugin`, a cookie plugin, or the
 * handler) only when it sends the response, so a hijacked reply would lose them. This copies them to
 * the raw response, where a later `writeHead` keeps every one it does not set itself. A
 * `Content-Length` is dropped, since the stream has no length. Not exported from the package.
 *
 * @param reply - The reply to take over.
 */
export const hijackReply = (reply: FastifyReply): void => {
  for (const [name, value] of Object.entries(reply.getHeaders())) {
    if (value !== undefined && name !== 'content-length') reply.raw.setHeader(name, value);
  }
  reply.raw.removeHeader('content-length');
  reply.hijack();
};
