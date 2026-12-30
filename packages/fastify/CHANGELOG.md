# @maroonedsoftware/fastify

## 0.5.0

### Minor Changes

- d13f616: A request body that cannot be read is answered with the status that says why. Every such failure used to be a 422.

  **Default change:** a body past its parser's `limit` is a 413, an unsupported `Content-Encoding` a 415, and a body cut short or not matching its `Content-Length` a 400. A body that was read but could not be parsed is still a 422 (or the parser's own 400). A client or test that checks for a 422 on an oversized body needs the 413.

- 2049a8e: Security: `requirePolicy` is meant for a route's `onRequest`, so a caller it refuses is answered before the body is read.

  It is now typed `onRequestAsyncHookHandler`, and the documentation and examples put it there. A route that has it in `preHandler` or `preValidation` works as before, and logs a warning at startup when the route accepts a body. Move the guard to fix it: `{ onRequest: [requirePolicy()] }`. `requireSignature` needs the body and stays in `preHandler`.

- 9993bdf: Security: JSON request bodies are no longer rewritten while they are parsed, and converting a bigint string is bounded.

  **Breaking:** `defaultParserMappings` no longer sets `bigIntReviver` on its JSON parsers. A string such as `"100n"` in a request body now arrives as that string, not as a `bigint`. Validate the field with `zBigint()` from `@maroonedsoftware/zod`, which could not work before because the value reached it already converted. A route that validates with `z.bigint()` or uses the converted value directly must change. To keep the old behaviour, pass a parser mapping whose `JsonParserOptions` has `reviver: bigIntReviver`.

  `bigIntReviver` leaves a string of more than 1000 digits as a string, and `zBigint()` rejects one.

- a8c7665: Security: the server feed says who may open it, and carries less by default.

  **Breaking:** `serverFeedRouter` (`@maroonedsoftware/koa/serverfeed`) and `serverFeedRoutes` (`@maroonedsoftware/fastify/serverfeed`) need a `policy`, and throw without one. The default used to be the MFA policy, which any user with two factors passes, while the feed shows the whole server's activity. Name a policy only operators pass. `policy: MFA_SATISFIED_POLICY` keeps the old behaviour, and `false` still admits any valid session.

  **Default change:** `ServerFeed.reportError` no longer puts the stack in `data.stack`; construct the feed with `includeStacks: true` to keep it. `ServerFeedLogger` mirrors only the message, not the parameters logged with it; pass `{ forwardParams: true }` as its fourth argument to keep them.

- 30f689f: Line up optional peer ranges with the packages they are used alongside:

  - `johnny5`: `kysely` moves from `^0.28.0` to `^0.29.5`. The old range could never be met together with `@maroonedsoftware/kysely`. If you use `@maroonedsoftware/johnny5/kysely` on Kysely 0.28, upgrade it.
  - `johnny5`: `ioredis` 6 is now accepted, and the range is `^5.10.1 || ^6.0.0`, as in `@maroonedsoftware/cache`.
  - `johnny5`: `pg` moves from `^8.20.0` to `^8.21.0`, as in `@maroonedsoftware/appconfig`.
  - `fastify`: `zod` moves from `^4.5.4` to `^4.6.6`, which `@maroonedsoftware/zod` already needs. An older `zod` meant two copies in one app.

- eb262c6: A server whose boot fails or is interrupted no longer keeps serving, and its `start` hooks no longer overlap its `shutdown` hooks.

  **Default change:** when a module's `start` hook throws, `builder.start()` still rejects with the error, and the server now closes: it stops listening, runs the `shutdown` hooks, and exits with code 1. It used to stay listening, half wired. Pass `closeOnStartFailure: false` to `start` to keep that and close it yourself. Catch the rejection either way, because an unhandled one ends the process before the `shutdown` hooks have run.

  A shutdown that begins while `start` hooks are running skips the ones not yet started, and waits up to `shutdownGraceMs` for the one in flight before it runs any `shutdown` hook. `builder.start()` then resolves, and an error from the interrupted hook is logged instead of thrown.

  `ServerKitCrashKind` gains `'startFailed'`, so an exhaustive `switch` over it needs the new case.

### Patch Changes

- 84d36f2: An SSE stream keeps the headers already set on the reply. `openSseReply` and `serverFeedRoutes` dropped them, so a stream opened from another origin arrived without the headers `corsPlugin` had set and the browser refused it. The stream's own headers still win.
- 78fc4f7: Remove dependencies the package never imported, so installs are smaller:

  - `authentication`: `arctic` and `zxcvbn-ts`. The password check uses the `@zxcvbn-ts/*` packages, which stay.
  - `fastify`: `@maroonedsoftware/appconfig`.
  - `koa`: `@maroonedsoftware/appconfig` and `luxon`.
  - `permissions`: `injectkit`.

  If your app imports one of these without declaring it, add it to your own dependencies. The likeliest case is `arctic`, which the OAuth 2.0 sign-in example uses.

- Updated dependencies [d13f616]
- Updated dependencies [6a66473]
- Updated dependencies [9993bdf]
- Updated dependencies [526b6f5]
- Updated dependencies [52dd812]
- Updated dependencies [8cf0179]
- Updated dependencies [ecb1f7f]
- Updated dependencies [5912f80]
- Updated dependencies [a8c7665]
- Updated dependencies [fef6b8c]
- Updated dependencies [9a92084]
- Updated dependencies [bca5c2a]
- Updated dependencies [f2398b8]
- Updated dependencies [eb262c6]
- Updated dependencies [78fc4f7]
  - @maroonedsoftware/servercore@0.7.0
  - @maroonedsoftware/authentication@8.0.0
  - @maroonedsoftware/zod@0.8.3
  - @maroonedsoftware/serverfeed@0.2.0

## 0.4.20

### Patch Changes

- Updated dependencies [4977f9a]
- Updated dependencies [3e60eb7]
- Updated dependencies [007c65c]
- Updated dependencies [3383f5e]
- Updated dependencies [be36cc3]
- Updated dependencies [4636254]
  - @maroonedsoftware/appconfig@2.8.0
  - @maroonedsoftware/authentication@7.1.0
  - @maroonedsoftware/zod@0.8.2
  - @maroonedsoftware/servercore@0.6.0

## 0.4.19

### Patch Changes

- Updated dependencies [0d8d021]
- Updated dependencies [ce25efb]
- Updated dependencies [1f4c3fc]
- Updated dependencies [a8ded17]
- Updated dependencies [4278907]
  - @maroonedsoftware/authentication@7.0.0

## 0.4.18

### Patch Changes

- Updated dependencies [77c2098]
  - @maroonedsoftware/authentication@6.11.0

## 0.4.17

### Patch Changes

- Updated dependencies [8153a7a]
  - @maroonedsoftware/authentication@6.10.1

## 0.4.16

### Patch Changes

- Updated dependencies [a2da287]
  - @maroonedsoftware/authentication@6.10.0

## 0.4.15

### Patch Changes

- Updated dependencies [46a118f]
- Updated dependencies [90f4cbd]
  - @maroonedsoftware/authentication@6.9.0

## 0.4.14

### Patch Changes

- 81615ac: Correct the published AGENTS.md guides against the source: fix snippets that did not compile, remove exports that do not exist, add missing ones, and bring the dependency lines in line with each package.json. No runtime change.
- Updated dependencies [81615ac]
  - @maroonedsoftware/appconfig@2.7.1
  - @maroonedsoftware/authentication@6.8.1
  - @maroonedsoftware/errors@1.9.2
  - @maroonedsoftware/logger@1.1.10
  - @maroonedsoftware/policies@0.6.10
  - @maroonedsoftware/servercore@0.5.1
  - @maroonedsoftware/serverfeed@0.1.7
  - @maroonedsoftware/zod@0.8.1

## 0.4.13

### Patch Changes

- Updated dependencies [fd37d3b]
- Updated dependencies [81482c7]
  - @maroonedsoftware/appconfig@2.7.0
  - @maroonedsoftware/servercore@0.5.0

## 0.4.12

### Patch Changes

- Updated dependencies [0345392]
  - @maroonedsoftware/authentication@6.8.0

## 0.4.11

### Patch Changes

- Updated dependencies [6993312]
- Updated dependencies [ab5d46d]
- Updated dependencies [6d74f67]
- Updated dependencies [44cbc0e]
- Updated dependencies [a3205b1]
- Updated dependencies [9c62bf3]
- Updated dependencies [df15d43]
  - @maroonedsoftware/authentication@6.7.0

## 0.4.10

### Patch Changes

- Updated dependencies [bafd84f]
  - @maroonedsoftware/authentication@6.6.0

## 0.4.9

### Patch Changes

- Updated dependencies [42100e9]
  - @maroonedsoftware/authentication@6.5.0

## 0.4.8

### Patch Changes

- Updated dependencies [d5d8c23]
  - @maroonedsoftware/authentication@6.4.0

## 0.4.7

### Patch Changes

- 653ba6b: A chunked request body (sent with `Transfer-Encoding` and no `Content-Length`) now counts as a body. The body gate decided from `Content-Length` alone, so a route that requires a body answered 411 to a valid HTTP/1.1 request, which is what Node's streamed `fetch` and OpenTelemetry's OTLP exporters send, and a route that forbids one let it through. `BodyGateRequest` gains `chunked`, which both adapters fill in from the request's headers.
- Updated dependencies [653ba6b]
  - @maroonedsoftware/servercore@0.4.1

## 0.4.6

### Patch Changes

- Updated dependencies [f9cbdbf]
  - @maroonedsoftware/servercore@0.4.0

## 0.4.5

### Patch Changes

- Updated dependencies [b0c037e]
  - @maroonedsoftware/authentication@6.3.1

## 0.4.4

### Patch Changes

- Updated dependencies [f5414a9]
  - @maroonedsoftware/authentication@6.3.0

## 0.4.3

### Patch Changes

- 87309a3: `createFastifyLogger` now keeps an `Error` passed as the first argument (`request.log.error(err)`, `log.error(err, 'message')`). It used to spread the error into a plain object, which dropped its non-enumerable `message` and `stack`, so the logged record lost the error. The error now reaches the `Logger` intact, with any child bindings (such as `reqId`) following it as a separate parameter.
- Updated dependencies [ba6e34c]
  - @maroonedsoftware/authentication@6.2.0

## 0.4.2

### Patch Changes

- Updated dependencies [9485c54]
  - @maroonedsoftware/authentication@6.1.0

## 0.4.1

### Patch Changes

- Updated dependencies [bb822a2]
  - @maroonedsoftware/authentication@6.0.0

## 0.4.0

### Minor Changes

- 831cb32: Log HTTP errors with the request they came from. The builder's `error`/`warn` listeners now forward the Koa `ctx` that `errorMiddleware` emits, and log `method`, `path`, `status`, `requestId`, and `correlationId` alongside the error. The path never includes the query string, which can carry credentials; for the same reason the synthesised 404 body emitted for logging drops the query string (the response body still echoes the full URL). A 4xx `HttpError` (401, 404, 409, 429, …) is now logged at `warn` instead of `error`, since it is the caller's fault rather than the server's; 5xx and non-HTTP errors stay at `error`.

  `@maroonedsoftware/fastify` had the same gap and gets the same fix: `errorPlugin` logs thrown errors and synthesised 404s with the request fields, logs anything that renders as a 4xx (including Fastify's own validation and parse errors) at `warn`, and keeps the query string out of the logged 404 body.

## 0.3.7

### Patch Changes

- Updated dependencies [bf6a68e]
- Updated dependencies [46cda6c]
- Updated dependencies [0075839]
- Updated dependencies [fa8d93e]
  - @maroonedsoftware/authentication@5.1.0

## 0.3.6

### Patch Changes

- Updated dependencies [a0f814a]
- Updated dependencies [182ea35]
- Updated dependencies [2ff613e]
- Updated dependencies [2344d46]
- Updated dependencies [b4cfb8a]
  - @maroonedsoftware/authentication@5.0.0

## 0.3.5

### Patch Changes

- Updated dependencies [e60c8c2]
- Updated dependencies [d544318]
- Updated dependencies [a9bf137]
  - @maroonedsoftware/authentication@4.34.0

## 0.3.4

### Patch Changes

- Updated dependencies [e1ef261]
- Updated dependencies [8a6163c]
- Updated dependencies [7b77bae]
- Updated dependencies [18c6070]
- Updated dependencies [6a0c667]
- Updated dependencies [bec7f86]
  - @maroonedsoftware/authentication@4.33.0

## 0.3.3

### Patch Changes

- Updated dependencies [5061396]
  - @maroonedsoftware/authentication@4.32.0

## 0.3.2

### Patch Changes

- b2c37da: Export `MFA_SATISFIED_POLICY` (`'auth.session.mfa.satisfied'`) from
  `@maroonedsoftware/authentication`, and use it as the `requirePolicy()` default in
  `@maroonedsoftware/koa` and `@maroonedsoftware/fastify` instead of the private literal each package
  declared for itself.

  The default gate is unchanged; only its source moved. What changes is that code mirroring the HTTP
  default from off the route path — a background job, or a `@maroonedsoftware/mcp` tool enforcing the
  same rule its route does — can reference the constant rather than carrying a copy of the string that
  silently diverges if the default ever changes.

  `MFA_SATISFIED_POLICY` is the only one of the eleven bundled policy names exported this way, because
  it is the only one that is a default rather than an explicit choice at the call site. The others stay
  literals.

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

- Updated dependencies [892a28b]
- Updated dependencies [b2c37da]
- Updated dependencies [89b874f]
  - @maroonedsoftware/authentication@4.31.0
  - @maroonedsoftware/servercore@0.3.0

## 0.3.1

### Patch Changes

- Updated dependencies [6d66a27]
  - @maroonedsoftware/servercore@0.2.2

## 0.3.0

### Minor Changes

- 1e7b442: Rebuild the adapter on Fastify's own model instead of a transliterated Koa stack.

  The server stack is now a list of `fastify-plugin`-wrapped plugins registered in order, replacing
  the `(app: FastifyInstance) => void` "middleware" list applied in a loop. `setupMiddleware` becomes
  `setupPlugins`, and each step is renamed to match: `errorMiddleware` to `errorPlugin`,
  `serverKitContextMiddleware` to `serverKitContextPlugin`, `corsMiddleware` to `corsPlugin`,
  `rateLimiterMiddleware` to `rateLimiterPlugin`, `authenticationMiddleware` to
  `authenticationPlugin`, and `serverKitDefaultMiddleware` to `serverKitDefaultPlugins`. The
  `ServerKitMiddleware` type is replaced by `ServerKitPlugin`, and a new `serverKitPlugin(name, fn)`
  helper wraps a custom step so its hooks apply to every route rather than being encapsulated.

  `corsPlugin` now registers `@fastify/cors` through `register` from inside its own plugin rather
  than calling it as a bare function against the root instance. Plugin load order keeps the CORS
  hook ahead of authentication, so a preflight is still answered before any scheme handler runs.

  The error and not-found handlers are async and return the reply, so Fastify tracks completion,
  instead of firing `reply.send` and discarding the result.

  Fastify's own logging is bridged onto the ServerKit `Logger` by the new `createFastifyLogger`, so
  startup lines, `request.log`, and plugin warnings go where the application logs instead of to a
  separate pino instance, and Fastify's duplicate per-request lines are silenced. `request.id` is now
  resolved from `X-Request-Id` by the builder's `genReqId` and is the source of `request.requestId`,
  so Fastify's request logging and ServerKit's agree on the id. Pass `fastify.logger`,
  `fastify.loggerInstance`, or `fastify.genReqId` to override any of it.

  Routes are now ordinary Fastify plugins. `ServerKitRouter` and its types are removed, along with
  `ServerKitMiddleware`, `ServerKitRouteHandler`, `sendJson`, and the `requestPath` /
  `requestMediaType` / `requestBodyLength` / `requestHeader` accessors, which existed only to
  re-create Koa's request API. `setupRoutes` now takes route plugins, each optionally wrapped as
  `{ plugin, prefix }`. Route guards (`requirePolicy`, `requireSignature`, `bodyParserMiddleware`)
  are typed as Fastify hook handlers and go in a route's `preHandler` (or `onRequest`) array.
  `serverFeedRouter` becomes `serverFeedRoutes` and returns a route plugin, guarding the stream in
  `onRequest` so an unauthorised client is rejected before the socket is taken over.

  Bodies are parsed through Fastify's content-type parser rather than a per-route middleware.
  `bodyParserPlugin` installs ServerKit's DI parsers as the server's parser and gates each request
  on the route's `config.body` allow-list, so the parsed value arrives on Fastify's own
  `request.body` and `request.parsedBody` is gone. `bodyParserMiddleware` is removed; a route now
  declares `{ config: { body: ['application/json'] } }` instead. The 400 / 411 / 415 / 422 contract
  is unchanged, `GET`, `HEAD`, and `TRACE` are exempt from the 411 since Fastify never parses them,
  and Fastify's `bodyLimit` now acts as a `Content-Length` pre-check answering 413. The ceiling
  enforced while reading is still the parser's own option, such as `JsonParserOptions.limit`.

  Add the `@maroonedsoftware/fastify/zod` subpath: `zodPlugin` installs Fastify's validator and
  serializer compilers backed by `@maroonedsoftware/zod`, and `ZodTypeProvider` infers a route's
  request and response types from its Zod schemas. Validation hands the handler the schema's output
  type and renders a failure through `errorPlugin` with the same field map `parseAndValidate`
  produces; responses are compiled once at boot with `fast-json-stringify`. `@maroonedsoftware/zod`,
  `zod`, and `fast-json-stringify` are optional peers, reachable only through the subpath.

  `corsPlugin` no longer wraps `@fastify/cors` with its own origin matcher, since that plugin already
  matches strings, RegExps, and arrays. Options now pass through unchanged, which changes two
  behaviours: with no `origin` the response header is a literal `*` rather than the reflected caller
  origin, and a fixed `origin` string is sent on every response rather than only when it equals the
  caller's. Pass a one-element array to match instead of sending a fixed value. `CorsOptions` is now
  an alias for `FastifyCorsOptions`. The guard refusing `credentials: true` alongside a `'*'` origin
  stays, and now also catches the case where `origin` is omitted entirely.

  Document and test `trustProxy`. `request.ipAddress` and the rate limiter's bucket key are Fastify's
  `request.ip`, so behind a load balancer every client shares one bucket until
  `fastify: { trustProxy: true }` is set. The option already worked through the builder's Fastify
  options; it now has tests covering both the address and the rate-limit bucketing, and the README
  explains why it stays off by default.

### Patch Changes

- Updated dependencies [0dd2dbb]
- Updated dependencies [d7ea313]
  - @maroonedsoftware/servercore@0.2.1
  - @maroonedsoftware/zod@0.8.0

## 0.2.0

### Minor Changes

- 97a75be: New package: the Fastify counterpart of `@maroonedsoftware/koa`, built on
  `@maroonedsoftware/servercore`.

  - `ServerKitServerBuilder` with the shared module lifecycle (`setup` / `start` / `ready` /
    `shutdown`), bounded graceful shutdown, a `host` option defaulting to every interface, and
    `builder.app` for third-party Fastify plugins and `app.inject()`.
  - The request context on `FastifyRequest` (`container`, `logger`, `requestId`, `correlationId`,
    `parsedBody`, `rawBody`, `authenticationSession`, `reply`, ...) with `ServerKitContext` as the DI
    token for the live request.
  - `errorMiddleware` (ServerKit's error rendering as `setErrorHandler` / `setNotFoundHandler`, with
    Fastify's own 4xx errors mapped to `HttpError`), `serverKitContextMiddleware`, and
    `serverKitDefaultMiddleware`.
  - `ServerKitRouter`, a Koa-style route collector mounted as an encapsulated plugin with
    `preHandler` guards.
  - `bodyParserMiddleware`, lazy per-route body parsing with the shared 400 / 411 / 415 / 422
    contract; Fastify's eager parsers are replaced so `request.raw` stays unread until a route
    parses it.
  - `corsMiddleware`, `rateLimiterMiddleware`, `authenticationMiddleware`, and the `requirePolicy` /
    `requireSignature` route guards, with the same semantics as `@maroonedsoftware/koa`;
    `serverKitDefaultMiddleware` builds the canonical stack (error → context → optional rate limiter
    → cors → authentication).
  - `openSseReply` for Server-Sent Events over a hijacked reply, and a `./serverfeed` subpath with
    `serverFeedRouter` over the `@maroonedsoftware/serverfeed` bus (optional peer), re-exporting
    the shared handler from `@maroonedsoftware/servercore/serverfeed`.
  - `sendJson` and the `requestPath` / `requestMediaType` / `requestBodyLength` / `requestHeader`
    helpers.
  - Re-exports of the shared core, the same set `@maroonedsoftware/koa` exposes.

### Patch Changes

- Updated dependencies [97a75be]
- Updated dependencies [7c99aba]
  - @maroonedsoftware/errors@1.9.1
  - @maroonedsoftware/servercore@0.2.0
  - @maroonedsoftware/appconfig@2.6.1
  - @maroonedsoftware/authentication@4.30.11
  - @maroonedsoftware/policies@0.6.9
