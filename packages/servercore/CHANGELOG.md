# @maroonedsoftware/servercore

## 0.7.0

### Minor Changes

- d13f616: A request body that cannot be read is answered with the status that says why. Every such failure used to be a 422.

  **Default change:** a body past its parser's `limit` is a 413, an unsupported `Content-Encoding` a 415, and a body cut short or not matching its `Content-Length` a 400. A body that was read but could not be parsed is still a 422 (or the parser's own 400). A client or test that checks for a 422 on an oversized body needs the 413.

- 9993bdf: Security: JSON request bodies are no longer rewritten while they are parsed, and converting a bigint string is bounded.

  **Breaking:** `defaultParserMappings` no longer sets `bigIntReviver` on its JSON parsers. A string such as `"100n"` in a request body now arrives as that string, not as a `bigint`. Validate the field with `zBigint()` from `@maroonedsoftware/zod`, which could not work before because the value reached it already converted. A route that validates with `z.bigint()` or uses the converted value directly must change. To keep the old behaviour, pass a parser mapping whose `JsonParserOptions` has `reviver: bigIntReviver`.

  `bigIntReviver` leaves a string of more than 1000 digits as a string, and `zBigint()` rejects one.

- eb262c6: A server whose boot fails or is interrupted no longer keeps serving, and its `start` hooks no longer overlap its `shutdown` hooks.

  **Default change:** when a module's `start` hook throws, `builder.start()` still rejects with the error, and the server now closes: it stops listening, runs the `shutdown` hooks, and exits with code 1. It used to stay listening, half wired. Pass `closeOnStartFailure: false` to `start` to keep that and close it yourself. Catch the rejection either way, because an unhandled one ends the process before the `shutdown` hooks have run.

  A shutdown that begins while `start` hooks are running skips the ones not yet started, and waits up to `shutdownGraceMs` for the one in flight before it runs any `shutdown` hook. `builder.start()` then resolves, and an error from the interrupted hook is logged instead of thrown.

  `ServerKitCrashKind` gains `'startFailed'`, so an exhaustive `switch` over it needs the new case.

### Patch Changes

- f2398b8: Security: a refused request signature no longer logs the signature that would have been accepted. `DefaultSignaturePolicy` drops `computedSignature` from the denial's `internalDetails`; the signature the request sent is still there.
- Updated dependencies [9993bdf]
- Updated dependencies [f18f2a0]
- Updated dependencies [a8c7665]
  - @maroonedsoftware/utilities@1.11.7
  - @maroonedsoftware/serverfeed@0.2.0

## 0.6.0

### Minor Changes

- 3383f5e: Security: `DefaultSignaturePolicy`, the rule behind `requireSignature` on Koa and Fastify, denies with `missing_secret` when the configured `secret` is blank. It used to accept requests signed with an empty key.
- 4636254: Fix server feed replay and SSE framing.

  - `handleServerFeed` sends the backlog as fast as the client reads it. A backlog over `maxBufferedBytes` (1 MB) used to drop the client before it received anything, again on every reconnect.
  - An event that cannot be JSON-encoded, such as a log line with a circular param, no longer stops the replay and leaves the client connected but never subscribed. The field is sent as `{ "unserializable": true }`.
  - `frameEvent` splits `data` at a bare carriage return and removes line breaks from `id` and `event`, and `frameComment` comments every line, so text a user wrote cannot forge another field.
  - `maxBufferedBytes` counts what the client has not read before the write, not the frame being written, so one large event no longer drops a client that is keeping up.
  - `SseStream.write` and `event` return `false` when the socket is full.

### Patch Changes

- be36cc3: Skip the remaining `shutdown` hooks once `shutdownBudgetMs` runs out. A timer firing just ahead of the clock could start one more hook after the budget was spent.
- Updated dependencies [4977f9a]
- Updated dependencies [ffa990c]
  - @maroonedsoftware/appconfig@2.8.0
  - @maroonedsoftware/multipart@1.4.0

## 0.5.1

### Patch Changes

- 81615ac: Correct the published AGENTS.md guides against the source: fix snippets that did not compile, remove exports that do not exist, add missing ones, and bring the dependency lines in line with each package.json. No runtime change.
- Updated dependencies [81615ac]
  - @maroonedsoftware/appconfig@2.7.1
  - @maroonedsoftware/errors@1.9.2
  - @maroonedsoftware/logger@1.1.10
  - @maroonedsoftware/multipart@1.3.9
  - @maroonedsoftware/policies@0.6.10
  - @maroonedsoftware/serverfeed@0.1.7
  - @maroonedsoftware/utilities@1.11.6

## 0.5.0

### Minor Changes

- 81482c7: Harden the shutdown path. A `shutdown` hook that throws no longer skips the hooks after it. Add opt-in `shutdownBudgetMs` (one limit on the whole shutdown), `gracefulCrash` (an orderly close and exit code 1 on `uncaughtException` and `unhandledRejection`), and `readyRequired` on a module (a failed `ready` hook closes the server). Add a public `close()` that starts the same orderly close as `SIGTERM`.

### Patch Changes

- Updated dependencies [fd37d3b]
  - @maroonedsoftware/appconfig@2.7.0

## 0.4.1

### Patch Changes

- 653ba6b: A chunked request body (sent with `Transfer-Encoding` and no `Content-Length`) now counts as a body. The body gate decided from `Content-Length` alone, so a route that requires a body answered 411 to a valid HTTP/1.1 request, which is what Node's streamed `fetch` and OpenTelemetry's OTLP exporters send, and a route that forbids one let it through. `BodyGateRequest` gains `chunked`, which both adapters fill in from the request's headers.

## 0.4.0

### Minor Changes

- f9cbdbf: Add `signRequestBody`, the outbound counterpart of `DefaultSignaturePolicy`, and optional replay protection for signed requests. `SignatureOptions` gains `prefix` (a literal such as `v1=` ahead of the encoded HMAC) and `timestamp: { header, maxAgeSeconds }`. With a timestamp, the HMAC covers `"<unix seconds>.<raw body>"` and the policy denies a missing (`missing_timestamp`), non-integer (`invalid_timestamp`), or out-of-window (`timestamp_out_of_window`, past or future) timestamp before checking the signature, reading "now" from the policy envelope. Configs without either field verify exactly as before.

## 0.3.0

### Minor Changes

- 89b874f: Scrub the `Authorization` credential from `rawHeaders` too, closing a leak in both adapters'
  authentication step.

  `authenticationPlugin` (fastify) and `authenticationMiddleware` (koa) delete the header after handing
  it to `AuthenticationSchemeHandler`, so it cannot be captured by downstream logging. But
  `IncomingMessage.rawHeaders` is a separate array Node fills at parse time and never keeps in sync
  with `headers`, so `delete req.headers.authorization` left the token sitting in `req.rawHeaders`.
  Anything serializing that array — a request logger, an error reporter, a proxy replaying headers —
  still captured it, which is precisely what the delete was there to prevent.

  Both adapters now also call the new `stripRawAuthorizationHeader` from `@maroonedsoftware/servercore`,
  which removes every `Authorization` pair from the array in place. It matches the name
  case-insensitively, only ever at an even index (so a header whose _value_ reads `"authorization"`
  survives), and handles duplicates, including adjacent ones.

  No API change for consumers. Code that was reaching into `rawHeaders` to recover the credential after
  the authentication step will now find nothing there — that was never a supported way to read it, and
  the supported one is an `AuthenticationHandler` registered for the scheme.

## 0.2.2

### Patch Changes

- 6d66a27: Mark the CORS origin helpers (`CorsOrigin`, `normalizeCorsOrigins`, `createOriginMatcher`) as
  Koa-only in the docs. `@fastify/cors` matches strings, RegExps, and arrays itself, so the Fastify
  adapter passes `origin` through and no longer uses them, and a gotcha warns against reintroducing
  the matcher there. The serverfeed line now names `serverFeedRoutes` for Fastify alongside Koa's
  `serverFeedRouter`. No runtime change.

## 0.2.1

### Patch Changes

- 0dd2dbb: Update the documentation that named the Fastify adapter's body parsing. The shared body gate and
  parser mappings are now used by `bodyParserPlugin` on Fastify, not a `bodyParserMiddleware`. No
  runtime change.

## 0.2.0

### Minor Changes

- 7c99aba: New package: the framework-agnostic core under ServerKit's HTTP adapters. It extracts from
  `@maroonedsoftware/koa` everything that does not depend on the serving framework so a Fastify
  adapter can share it:

  - `ServerKitModule`, the module lifecycle contract.
  - The body parsers (`JsonParser`, `TextParser`, `FormParser`, `MultipartParser`, `BinaryParser`),
    `defaultParserMappings`, and `ServerKitBodyParser`, which now matches content types with
    `type-is` directly and accepts either a raw `IncomingMessage` or an object carrying one as `req`.
  - `assertBodyExpectation` and `parseRouteBody`, the per-route body status contract
    (400 / 411 / 415 / 422).
  - `renderError` and `notFoundBody`, the error-rendering rules every adapter must apply.
  - `resolveRequestIdentity` for `X-Correlation-Id` / `X-Request-Id`.
  - The `RateLimiter` token and `consumeRateLimit`.
  - `normalizeCorsOrigins`, `createOriginMatcher`, and `createAnonymousPathMatcher`.
  - `SignatureOptions`, `SignaturePolicyContext`, `DefaultSignaturePolicy`, and
    `assertRequestSignature`.
  - `openSseStream` passes a no-op callback to `res.setTimeout(0)`, so the transport also works on
    an injected response (Fastify's `app.inject`) whose `setTimeout` requires one.
  - A `./serverfeed` subpath with `handleServerFeed`, `ServerFeedContext`, and
    `serverFeedFilterFromQuery`; `@maroonedsoftware/serverfeed` is an optional peer.
  - The SSE transport (`openSseStream`, frames, `resolveLastEventId`). `SseContext` gains an optional
    `hijack` hook for frameworks that hand over the raw response explicitly, and its Koa-specific
    `status` field is now optional.
  - `ServerKitServerBuilderBase`, the abstract server lifecycle (DI registration, parser wiring,
    module hooks, signal handling, bounded graceful shutdown). An adapter implements `listen(port,
signal)` and inherits everything else; `finalizeRegistry(registry)` lets it register defaults after the module `setup` hooks. `DEFAULT_SHUTDOWN_GRACE_MS` and `ServerKitStartOptions`
    live here too.

### Patch Changes

- Updated dependencies [97a75be]
  - @maroonedsoftware/errors@1.9.1
  - @maroonedsoftware/appconfig@2.6.1
  - @maroonedsoftware/multipart@1.3.8
  - @maroonedsoftware/policies@0.6.9
