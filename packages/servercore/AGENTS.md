# AGENTS.md — @maroonedsoftware/servercore

Machine-oriented guide for AI agents. Human prose and long-form examples live in [README.md](./README.md).
Repo-wide conventions live in the [root AGENTS.md](../../AGENTS.md).

## Purpose

The framework-neutral half of ServerKit's HTTP layer: the module lifecycle contract, body
parsers and their dispatch, the error-rendering rules, request identity, rate limiting, CORS
origin matching, the HMAC signature policy, and the SSE transport. `koa` and `fastify` are thin
adapters over it and re-export what applications use. Import this package directly only when
writing another framework adapter or a library that must run under either adapter; an
application should import from its adapter package instead.

## Install

```bash
pnpm add @maroonedsoftware/servercore
```

Required peers: none. Optional peer: `@maroonedsoftware/serverfeed` — unlocks the `./serverfeed`
subpath.

Runtime dependencies: `appconfig`, `errors`, `logger`, `multipart`, `policies`, `utilities`,
plus `@hapi/bourne`, `inflation`, `injectkit`, `luxon`, `qs`, `rate-limiter-flexible`,
`raw-body`, `type-is`.

## Position in the graph

- **Depends on:** `appconfig`, `errors`, `logger`, `multipart`, `policies`, `utilities`.
  Deliberately **not** `authentication` (L2): the session-aware pieces stay in each adapter.
- **Depended on by:** `koa`, `fastify`, and `johnny5` (type-only optional peer for `ServerKitModule`).
- **Subpath exports:** `./serverfeed` — `handleServerFeed` and the query filter for the
  `@maroonedsoftware/serverfeed` bus. A subpath so the bus stays an optional peer: nothing
  reachable from the root barrel imports it.

## API surface

### Lifecycle

| Export                       | Kind           | Shape                                                                                                                                                                                                                                                                   | Notes                                                                                                                                                                                                                                               |
| ---------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ServerKitModule<ConfigT>`   | interface      | `{ name?, setup?, start?, ready?, readyRequired?, shutdown? }`                                                                                                                                                                                                          | See the lifecycle table in the root AGENTS.md.                                                                                                                                                                                                      |
| `ServerKitServerBuilderBase` | abstract class | `setup(config, logger, modules, parserMappings?)`, `start(port, options?)`, `whenReady()`, `close()`, `get lifecycleSignal`, `protected abstract listen(port, signal)`, `protected finalizeRegistry(registry)`, `protected crash(kind, reason)`, `protected shutdown()` | The shared lifecycle. `finalizeRegistry` runs after the module `setup` hooks and before the container is built, for adapter defaults. Sets Luxon's default zone to UTC on construction. `start` awaits the `start` hooks and rejects if one throws. |
| `ServerKitStartOptions`      | interface      | `{ shutdownGraceMs?: number; shutdownBudgetMs?: number; gracefulCrash?: boolean; closeOnStartFailure?: boolean }`                                                                                                                                                       | Grace defaults to 10 s, `0` force-closes immediately. No budget and no crash handling unless set.                                                                                                                                                   |
| `ServerKitCrashKind`         | type           | `'uncaughtException' \| 'unhandledRejection' \| 'requiredReadyFailed'`                                                                                                                                                                                                  | What failed, as passed to `crash`, which logs it, sets a failing exit code, and starts one `close()`.                                                                                                                                               |
| `DEFAULT_SHUTDOWN_GRACE_MS`  | constant       | `10_000`                                                                                                                                                                                                                                                                | —                                                                                                                                                                                                                                                   |

### Body parsing

| Export                                 | Kind           | Shape                                                                                          | Notes                                                                                       |
| -------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `ServerKitParser`                      | abstract class | `parse(req: IncomingMessage): Promise<ServerKitParserResult>`                                  | Reads the raw Node request.                                                                 |
| `ServerKitParserResult`                | type           | `{ parsed: unknown; raw: BinaryLike }`                                                         | —                                                                                           |
| `ServerKitParserMapping`               | type           | `{ parser: Constructor<ServerKitParser>; options?: { id, instance } }`                         | —                                                                                           |
| `defaultParserMappings`                | constant       | `Record<string, ServerKitParserMapping>`                                                       | `json`, `application/*+json`, `urlencoded`, `text`, `multipart`, octet-stream/pdf/zip/gzip. |
| `ServerKitParserMappings`              | class          | `extends Map<string, ServerKitParser>`                                                         | DI token (`useMap`).                                                                        |
| `ServerKitBodyParser`                  | class          | `readonly mimeTypes: string[]`, `parse(source: ServerKitBodySource)`                           | Matches with `type-is`; wildcard keys resolve to their parser. 415 when nothing matches.    |
| `ServerKitBodySource`                  | type           | `IncomingMessage \| { req: IncomingMessage }`                                                  | A Koa ctx satisfies the second shape.                                                       |
| `BodyGateRequest`                      | interface      | `{ length: number; chunked?: boolean; type: string; is(types: string[]) }`                     | Structural input for the gate.                                                              |
| `assertBodyExpectation`                | function       | `(request: BodyGateRequest, contentTypes: string[]) => boolean`                                | 400 unexpected body / 411 missing / 415 not allowed. `true` means "parse now".              |
| `parseRouteBody`                       | function       | `(parser: ServerKitBodyParser, source: ServerKitBodySource) => Promise<ServerKitParserResult>` | Rethrows `HttpError`; a read failure keeps its 400/413/415; anything else becomes 422.      |
| `JsonParser` / `JsonParserOptions`     | class          | —                                                                                              | `@hapi/bourne`, strict by default, options can carry a `reviver`; none by default.          |
| `TextParser` / `TextParserOptions`     | class          | —                                                                                              | —                                                                                           |
| `FormParser` / `FormParserOptions`     | class          | —                                                                                              | Uses `qs`.                                                                                  |
| `MultipartParser`                      | class          | —                                                                                              | Wraps `@maroonedsoftware/multipart`; lazy.                                                  |
| `BinaryParser` / `BinaryParserOptions` | class          | —                                                                                              | 20 MB default limit.                                                                        |

### Errors and identity

| Export                   | Kind      | Shape                                               | Notes                                                                                                                          |
| ------------------------ | --------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `renderError`            | function  | `(error: unknown) => RenderedError`                 | `HttpError` → own status/message/details/headers; `ServerkitError` → 500 **with** details; else generic 500, no `details` key. |
| `notFoundBody`           | function  | `(url: string) => RenderedErrorBody`                | `{ statusCode: 404, message: 'Not Found', details: { url } }`.                                                                 |
| `RenderedError`          | interface | `{ status; body: RenderedErrorBody; headers? }`     | —                                                                                                                              |
| `RenderedErrorBody`      | interface | `{ statusCode; message; details? }`                 | —                                                                                                                              |
| `resolveRequestIdentity` | function  | `(headers: IncomingHttpHeaders) => RequestIdentity` | First header value or `crypto.randomUUID()`.                                                                                   |
| `RequestIdentity`        | interface | `{ correlationId; requestId }`                      | —                                                                                                                              |
| `CORRELATION_ID_HEADER`  | constant  | `'x-correlation-id'`                                | —                                                                                                                              |
| `REQUEST_ID_HEADER`      | constant  | `'x-request-id'`                                    | —                                                                                                                              |

### Guards

| Export                        | Kind                       | Shape                                                                                                                | Notes                                                                                           |
| ----------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `RateLimiter`                 | interface + abstract class | `extends RateLimiterAbstract`                                                                                        | DI token for a `rate-limiter-flexible` limiter.                                                 |
| `consumeRateLimit`            | function                   | `(rateLimiter: RateLimiter, key: string) => Promise<void>`                                                           | Throws 429 with `retry-after` / `x-ratelimit-*` headers.                                        |
| `CorsOrigin`                  | type                       | `string \| (string \| RegExp)[]`                                                                                     | Koa adapter only; see the note below the table.                                                 |
| `normalizeCorsOrigins`        | function                   | `(origin?: CorsOrigin) => (string \| RegExp)[]`                                                                      | `undefined` → `['*']`; a string is one origin. Koa only.                                        |
| `createOriginMatcher`         | function                   | `(matchers) => (requestOrigin: string) => string`                                                                    | Reflects the origin on match, `''` otherwise. Koa only.                                         |
| `createAnonymousPathMatcher`  | function                   | `(paths?: (string \| RegExp)[]) => (path: string) => boolean`                                                        | Strings exact, RegExps tested.                                                                  |
| `stripRawAuthorizationHeader` | function                   | `(rawHeaders: string[]) => void`                                                                                     | Removes every `Authorization` pair from a Node `rawHeaders` array, in place.                    |
| `REQUIRE_SIGNATURE_POLICY`    | constant                   | `'request.signature.valid'`                                                                                          | —                                                                                               |
| `SignatureOptions`            | type                       | `{ header, secret, algorithm, digest, prefix?, timestamp? }`                                                         | Stored in `AppConfig`, resolved by key. Omit both optionals for a bare HMAC.                    |
| `SignatureTimestampOptions`   | type                       | `{ header: string; maxAgeSeconds: number }`                                                                          | Signs `"<ts>.<rawBody>"`; window applies to past and future skew.                               |
| `SignatureFailureReason`      | type                       | `'missing_secret' \| 'missing_timestamp' \| 'invalid_timestamp' \| 'timestamp_out_of_window' \| 'invalid_signature'` | The policy's denial reasons. `missing_secret` means a blank configured secret; it fails closed. |
| `SignaturePolicyContext<T>`   | interface                  | `{ rawBody: BinaryLike; getHeader: (name) => string; options: T }`                                                   | The policy context for a signature scheme.                                                      |
| `DefaultSignaturePolicy`      | class                      | `extends Policy<SignaturePolicyContext>`                                                                             | HMAC over `rawBody` (or `"<ts>.<rawBody>"`), `timingSafeEqual`. Clock is `envelope.now`.        |
| `SignatureRequest`            | interface                  | `{ rawBody; getHeader }`                                                                                             | —                                                                                               |
| `assertRequestSignature<T>`   | function                   | `(container, request: SignatureRequest, optionsKey: string, policy?: string) => Promise<void>`                       | Resolves `AppConfig` and `PolicyService` from `container`; asserts with 401.                    |
| `signRequestBody`             | function                   | `({ secret, body, algorithm?, digest?, timestamp?: DateTime, prefix? }) => { signature, timestamp? }`                | Outbound counterpart of the policy. Defaults `sha256` / `hex`, no prefix.                       |
| `SignRequestBodyInput`        | type                       | Input to `signRequestBody`                                                                                           | —                                                                                               |
| `SignedRequestBody`           | type                       | `{ signature: string; timestamp?: string }`                                                                          | Header values; the caller names the headers.                                                    |

### SSE

| Export                                     | Kind                  | Shape                                                              | Notes                                                                                                                                               |
| ------------------------------------------ | --------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openSseStream`                            | function              | `(ctx: SseContext, options?: SseStreamOptions) => SseStream`       | Sets `status`/`respond` for Koa, calls `hijack` for Fastify, then owns `res`.                                                                       |
| `SseStream`                                | interface             | `write`, `event`, `comment`, `onClose`, `close`, `readonly closed` | Writes after close are no-ops. `write` / `event` return `false` when the socket is full; wait for `res`'s `drain` before sending more of a backlog. |
| `SseStreamOptions`                         | interface             | `{ heartbeatMs?, maxBufferedBytes?, headers?, signal? }`           | Pass the server's lifecycle signal as `signal`.                                                                                                     |
| `SseContext`                               | interface             | `{ status?, respond?, res: SseResponse, hijack?() }`               | Structural; a Koa ctx or `{ res: reply.raw, hijack }` both fit.                                                                                     |
| `SseResponse`                              | interface             | Raw response sink, including `writableLength`                      | —                                                                                                                                                   |
| `SseFrame` / `frameEvent` / `frameComment` | interface / functions | Frame shape and serialisers                                        | Safe with user text: splits at CR, LF and CRLF, strips them from `id` / `event`.                                                                    |
| `resolveLastEventId`                       | function              | `(header: string, queryLastEventId: unknown) => number`            | —                                                                                                                                                   |
| `firstQueryValue`                          | function              | `(value: unknown) => string \| undefined`                          | —                                                                                                                                                   |
| `DEFAULT_SSE_HEARTBEAT_MS`                 | constant              | `15_000`                                                           | `0` disables.                                                                                                                                       |
| `DEFAULT_SSE_MAX_BUFFERED_BYTES`           | constant              | `1_000_000`                                                        | A client with more than this unread is dropped, and reconnects with `Last-Event-ID`. The frame being written does not count.                        |

### `./serverfeed`

| Export                      | Kind      | Shape                                                                            | Notes                                                                                    |
| --------------------------- | --------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `handleServerFeed`          | function  | `(ctx: ServerFeedContext, feed: ServerFeed, options?: SseStreamOptions) => void` | Replays from `Last-Event-ID` at the client's pace, then streams live events until close. |
| `ServerFeedContext`         | interface | `extends SseContext` with `query: Record<string, unknown>` and `get(header)`     | Structural; each adapter builds one from its request.                                    |
| `serverFeedFilterFromQuery` | function  | `(query: Record<string, unknown>) => ServerFeedFilter`                           | `?source=a,b&kind=progress&level=warn&correlationId=…`.                                  |

## Canonical usage

An adapter's error handler and body gate, the two places the shared rules matter most:

```typescript
import { renderError, notFoundBody, assertBodyExpectation, parseRouteBody, ServerKitBodyParser } from '@maroonedsoftware/servercore';
import typeis from 'type-is';

// Error boundary
const { status, body, headers } = renderError(error);

// Per-route body gate, then parse from the raw Node request
if (assertBodyExpectation({ length, chunked, type, is: types => typeis(req, types) }, ['application/json'])) {
  const { parsed, raw } = await parseRouteBody(container.get(ServerKitBodyParser), req);
}
```

## Rules for generated code

- Subclass `ServerKitServerBuilderBase` for a new adapter and implement only `listen`: bind the
  framework's server, resolve with the Node `http.Server` once listening, and make an abort of
  `signal` call `server.close()`. Do not reimplement the hook ordering or the shutdown drain.
- Call `renderError` for every error response. Never re-derive which details reach the client.
- Enforce a route's body contract with `assertBodyExpectation` before `parseRouteBody`, so the
  400/411/413/415/422 statuses stay identical across adapters.
- Pass a raw `IncomingMessage` (or an object carrying it as `req`) to `ServerKitBodyParser.parse`.
- Keep `SseContext` structural: supply `hijack` from a framework that needs one and let the
  stream own `res` afterwards.
- Do not import `@maroonedsoftware/authentication` here. Session-aware guards belong to the
  adapters.
- Import `handleServerFeed` from `@maroonedsoftware/servercore/serverfeed`, never from the root.

## Gotchas

- **`renderError` is a data-exposure boundary.** A bare `ServerkitError` sends its `details`; a
  plain `Error` sends nothing. Throwing `new Error('...')` silently drops everything the client
  could have been told.
- **`ServerKitBodyParser` matches with `type-is`**, which returns the concrete media type, not
  the registered pattern. Wildcard keys (`application/*+json`) are resolved by a second pass;
  do not rely on `Map.get` with the matched type.
- **`assertBodyExpectation` returns `false` for "no body allowed and none sent".** Only a `true`
  result should reach `parseRouteBody`.
- **`BodyGateRequest.chunked` is optional, and leaving it out misreads chunked bodies.** A body is
  present when `length > 0` or `chunked` is `true`. An adapter that omits `chunked` sees a chunked
  request as no body at all, so a route that requires one answers 411.
- **`RateLimiter` is a declaration-merged token**, because `rate-limiter-flexible` exports
  `RateLimiterAbstract` as a type only. Do not split it.
- **The CORS origin helpers are Koa-only**, unlike everything else here. `@koa/cors` takes a
  string or a resolver function, so a RegExp allow-list has to be matched in ServerKit;
  `@fastify/cors` matches strings, RegExps, and arrays itself, so `corsPlugin` passes `origin`
  through untouched. Do not "restore parity" by reintroducing the matcher on the Fastify side.
- **`ServerKitServerBuilderBase.shutdown` calls `process.exit()`** once the hooks finish, and it
  runs off the Node server's `close` event. Tests must spy on `process.exit`.
- **A `start` hook that throws closes the server.** `start()` rejects with the error, and the close
  (drain, `shutdown` hooks, exit code 1) is already running. Catch the rejection so it can finish:
  unhandled, it ends the process first. `closeOnStartFailure: false` leaves the server listening for
  the caller to close.
- **A shutdown mid-boot skips the `start` hooks not yet run** and waits up to `shutdownGraceMs` for
  the one in flight before any `shutdown` hook runs. `start()` then resolves with a closing server.
- **A timestamped signature is verified over the timestamp header verbatim.** The policy signs
  the exact string it received (after checking it is an unsigned integer), so the sender must
  sign the same string it sends. `signRequestBody` returns both from one call; do not format
  the timestamp separately.
- **`openSseStream` sets `ctx.status`/`ctx.respond` unconditionally** (they are harmless extra
  properties on a non-Koa context) and calls `hijack` exactly once before any write.
- **`handleServerFeed` subscribes only once the client has caught up.** The replay pauses when the
  socket is full and resumes on `drain`, reading later events from the bus's buffer. Do not go back
  to writing the backlog in one loop: nothing flushes during it, so a large one always passed
  `maxBufferedBytes` and dropped the client, on every reconnect.
- **An event that cannot be JSON-encoded is sent with that field as `{ unserializable: true }`.**
  This covers circular references and BigInts on the feed only. `SseStream.event` itself still throws.

## Working inside this package

```
src/
  index.ts                         Root barrel
  serverkit.module.ts              ServerKitModule
  serverkit.server.builder.base.ts ServerKitServerBuilderBase, ServerKitStartOptions, DEFAULT_SHUTDOWN_GRACE_MS
  serverkit.bodyparser.ts          ServerKitBodyParser, ServerKitParserMappings, ServerKitBodySource
  body.gate.ts                     assertBodyExpectation, parseRouteBody
  parsers/                         serverkit.parser, json, text, form, multipart, binary, serverkit.default.parsers
  policies/request.signature.valid.policy.ts   SignatureOptions, DefaultSignaturePolicy, assertRequestSignature
  policies/request.body.signer.ts  signRequestBody (and the HMAC both sides share)
  errors/error.renderer.ts         renderError, notFoundBody
  request/request.identity.ts      resolveRequestIdentity
  ratelimit/rate.limiter.ts        RateLimiter, consumeRateLimit
  cors/cors.origin.ts              normalizeCorsOrigins, createOriginMatcher
  authentication/anonymous.paths.ts  createAnonymousPathMatcher
  authentication/raw.authorization.header.ts  stripRawAuthorizationHeader
  sse/                             sse.frame, sse.request, sse.stream
  serverfeed.ts                    Subpath entry for ./serverfeed
  serverfeed/server.feed.stream.ts handleServerFeed, ServerFeedContext, serverFeedFilterFromQuery
```

Tests are in `tests/`, mirroring `src/`.

Invariants a change must not break:

- **Nothing reachable from `src/index.ts` may import `@maroonedsoftware/serverfeed`.** It is an
  optional peer reachable only through `./serverfeed`; the `build` script lists both tsup entries.

- `renderError`'s three-way split (`HttpError` / `ServerkitError` / `Error`) is a security
  boundary shared with `@maroonedsoftware/policies`' `assert`. Changing which payload reaches
  the client is a security change.
- The body gate's status contract (400 / 411 / 413 / 415 / 422) is what both adapters promise.
- Signature comparison must stay constant-time (`timingSafeEqual`), and the secret must never
  reach `details` or the response.
- `signRequestBody` and `DefaultSignaturePolicy` compute the HMAC through the same
  `computeRequestSignature`, and with neither `prefix` nor `timestamp` set the policy must keep
  verifying a bare `HMAC(rawBody)` exactly as before.
- The SSE stream must keep owning the socket and swallowing disconnect teardown.
- Graceful shutdown must remain bounded: long-lived connections are force-closed once the grace
  period elapses so `close()` can never hang.
- No import of `@maroonedsoftware/authentication`; this package is L1.

User-visible changes need a changeset in `.changeset/`. A new export must also land in the
`README.md` feature list and the API surface table above; the root `README.md` and root
`AGENTS.md` package index list this package.
