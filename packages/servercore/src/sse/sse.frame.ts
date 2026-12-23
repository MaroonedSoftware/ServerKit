/**
 * Server-Sent Events frame formatting. Pure string building with no Koa, stream, or socket
 * dependency, so the same helpers serve `openSseStream`, a test, or any other sink.
 */

/** Every line ending an SSE client recognises: CRLF, a lone LF, and a lone CR. */
const LINE_ENDING = /\r\n|\r|\n/;

/** Drop what would end a single-line field early (CR, LF), or make a client ignore an `id` (NUL). */
const singleLine = (text: string): string => text.replaceAll('\r', '').replaceAll('\n', '').replaceAll('\0', '');

/** One SSE frame. Every field is optional; a frame carrying only `data` is the common case. */
export interface SseFrame {
  /** Event id. The browser echoes the most recent one back as `Last-Event-ID` on reconnect. */
  id?: number | string;
  /** Event name the client listens for; omit for the default `message` event. */
  event?: string;
  /** Payload. A string is sent verbatim; anything else is JSON-encoded. */
  data?: unknown;
  /** Reconnection delay in ms the client should apply after a drop. */
  retry?: number;
}

/**
 * Format an {@link SseFrame} as a wire frame, terminated by the blank line that dispatches it.
 *
 * A multi-line string payload is split across several `data:` lines, as the spec requires (the
 * client rejoins them with newlines). Non-string payloads are JSON-encoded and so are always
 * single-line.
 *
 * No field can start another one. A payload is split at every line ending the spec recognises,
 * a bare carriage return included, and line breaks and NUL are removed from `id` and `event`,
 * which have no multi-line form. Text a user wrote is therefore safe to send in any of them.
 *
 * @param frame - The frame fields to serialize; omitted fields produce no line.
 * @returns The complete SSE frame, including its terminating blank line.
 *
 * @example
 * ```typescript
 * frameEvent({ id: 7, event: 'feed', data: { message: 'hi' } });
 * // 'id: 7\nevent: feed\ndata: {"message":"hi"}\n\n'
 * ```
 */
export function frameEvent(frame: SseFrame): string {
  let out = '';
  if (frame.id !== undefined) out += `id: ${singleLine(String(frame.id))}\n`;
  if (frame.event !== undefined) out += `event: ${singleLine(frame.event)}\n`;
  if (frame.retry !== undefined) out += `retry: ${frame.retry}\n`;
  if (frame.data !== undefined) {
    const payload = typeof frame.data === 'string' ? frame.data : JSON.stringify(frame.data);
    for (const line of payload.split(LINE_ENDING)) out += `data: ${line}\n`;
  }
  return `${out}\n`;
}

/**
 * Format an SSE comment line. Clients ignore comments, so they are the standard way to keep a
 * socket (and any intermediary proxy) warm without emitting a real event.
 *
 * @param text - Comment body. Text of several lines becomes several comment lines.
 * @returns The comment frame, including its terminating blank line.
 */
export function frameComment(text: string): string {
  return `${text
    .split(LINE_ENDING)
    .map(line => `: ${line}\n`)
    .join('')}\n`;
}
