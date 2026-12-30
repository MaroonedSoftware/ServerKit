import { httpError, IsHttpError } from '@maroonedsoftware/errors';
import { ServerKitBodyParser, ServerKitBodySource } from './serverkit.bodyparser.js';
import { ServerKitParserResult } from './parsers/serverkit.parser.js';

/**
 * The request facts a per-route body gate needs, expressed structurally so each HTTP adapter can
 * build one from its own request object (Koa's `ctx.request`, or Fastify's headers plus `type-is`).
 */
export interface BodyGateRequest {
  /** Declared body length in bytes; `0` when there is no body, or when it is chunked. */
  length: number;
  /**
   * Whether the request announces a body by `Transfer-Encoding` rather than `Content-Length`. A
   * chunked body has no declared length, so without this a valid HTTP/1.1 body (what Node's own
   * `fetch` sends for a streamed request, and what OpenTelemetry's OTLP exporters send) reads as no
   * body at all and a route that requires one answers 411.
   */
  chunked?: boolean;
  /** The request's media type without parameters (e.g. `application/json`), or `''` when absent. */
  type: string;
  /** Content-type matcher with `type-is` semantics: the matched type, or a falsy value when none match. */
  is: (types: string[]) => string | false | null;
}

/**
 * Enforces a route's body expectation before any bytes are parsed. This is the status contract
 * every adapter shares (koa's `bodyParserMiddleware`, fastify's `bodyParserPlugin`):
 *
 * - `contentTypes` empty: a body is not allowed. Throws **400** when one is present.
 * - `contentTypes` non-empty: a body is required. Throws **411** when absent and **415** when its
 *   `Content-Type` is not in the allow-list.
 *
 * A body is present when it declares a length or is sent chunked; see {@link BodyGateRequest.chunked}.
 *
 * @param request - The request facts; see {@link BodyGateRequest}.
 * @param contentTypes - Allowed MIME types for this route; empty to forbid a body.
 * @returns `true` when the caller should now parse the body, `false` when there is nothing to parse.
 * @throws {HttpError} 400, 411, or 415 as described above.
 */
export const assertBodyExpectation = (request: BodyGateRequest, contentTypes: string[]): boolean => {
  const hasBody = request.length > 0 || request.chunked === true;

  if (contentTypes.length === 0) {
    if (hasBody) {
      throw httpError(400).withDetails({ body: 'Unexpected body' });
    }
    return false;
  }

  if (hasBody) {
    if (!request.is(contentTypes)) {
      throw httpError(415).withDetails({
        'content-type': `must be ${contentTypes.length > 1 ? 'one of ' : ''}${contentTypes.join(', ')}`,
        value: request.type,
      });
    }
    return true;
  }

  throw httpError(411);
};

/** The statuses `raw-body` and `inflation` put on the errors they throw while reading a body. */
const BODY_READ_STATUSES = [400, 413, 415] as const;

/** The status a body-reading library put on its error, when it is one of {@link BODY_READ_STATUSES}. */
const bodyReadStatus = (error: unknown) => {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
  return BODY_READ_STATUSES.find(status => status === error.status);
};

/**
 * Parses a route body through the registered {@link ServerKitBodyParser}, normalising failures:
 *
 * - an `HttpError` thrown by a parser (a 400 for malformed JSON, the dispatcher's own 415) is
 *   rethrown as-is;
 * - a failure to read the body keeps the status the reader gave it: **413** past the parser's
 *   `limit`, **415** for an unsupported `Content-Encoding`, **400** for a body cut short or not
 *   matching its `Content-Length`;
 * - anything else becomes a **422**.
 *
 * The original error is the `cause` of the last two.
 *
 * @param parser - The body parser resolved from the request scope.
 * @param source - The raw request, or an object carrying it as `req`.
 * @returns The parsed value and raw bytes.
 * @throws {HttpError} A parser's own HTTP error, 400, 413, or 415 for a body that could not be read, or 422
 *   `Invalid request body format`.
 */
export const parseRouteBody = async (parser: ServerKitBodyParser, source: ServerKitBodySource): Promise<ServerKitParserResult> => {
  try {
    return await parser.parse(source);
  } catch (error) {
    if (IsHttpError(error)) {
      throw error;
    }
    const status = bodyReadStatus(error);
    if (status !== undefined) {
      throw httpError(status).withCause(error as Error);
    }
    throw httpError(422)
      .withCause(error as Error)
      .withDetails({ body: 'Invalid request body format' });
  }
};
