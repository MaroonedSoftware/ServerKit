# @maroonedsoftware/mcp

## 0.11.1

### Patch Changes

- 78fc4f7: Remove optional peers, and one dependency, the package never imported:

  - `mcp`: the optional `@maroonedsoftware/cache` peer. You can still back the SDK's `eventStore` with it; declare it in your app.
  - `scim`: the optional `koa` peer, which `@maroonedsoftware/koa` already requires, and the `@maroonedsoftware/utilities` dependency.

- Updated dependencies [6a66473]
- Updated dependencies [526b6f5]
- Updated dependencies [52dd812]
- Updated dependencies [8cf0179]
- Updated dependencies [ecb1f7f]
- Updated dependencies [5912f80]
- Updated dependencies [fef6b8c]
- Updated dependencies [9a92084]
- Updated dependencies [bca5c2a]
- Updated dependencies [78fc4f7]
  - @maroonedsoftware/authentication@8.0.0

## 0.11.0

### Minor Changes

- 08d384c: Bound what one MCP caller can cost the server, and check where requests come from.

  - A tool name longer than 128 characters is no longer compared with every registered tool. A 900 KB name blocked the process for about 5 seconds.
  - `McpConfig.maxSessions` caps stateful sessions, at 1,000 by default. At the limit a new session replaces the longest-idle one of the subject holding the most, or is answered 503 when those are all in use. Raise it if you expect more clients connected at once.
  - `McpConfig.allowedHosts` and `allowedOrigins` answer any other `Host` or `Origin` with 403. An endpoint running with `allowUnauthenticated` now answers only to loopback by default, against DNS rebinding: list its name in `allowedHosts` to reach it another way. Stateless routes must pass the new `getHeader` option to `dispatch` for these checks to run.
  - `dispatchStateful` answers 400 to a POST with no parsed body, which the SDK would otherwise read with no size limit.

### Patch Changes

- 007c65c: Raise the minimum versions of dependencies with published security advisories: `@modelcontextprotocol/sdk` to 1.32.0 and `zod` to 4.6.6.

  `koa` and `fastify` are peer dependencies, so your app chooses their versions. Upgrade to `koa` 3.3.1 and `fastify` 5.12.5 or later to get their fixes.

- Updated dependencies [3e60eb7]
- Updated dependencies [3e60eb7]
- Updated dependencies [4cf3e77]
  - @maroonedsoftware/authentication@7.1.0
  - @maroonedsoftware/cache@0.7.0

## 0.10.5

### Patch Changes

- Updated dependencies [0d8d021]
- Updated dependencies [ce25efb]
- Updated dependencies [1f4c3fc]
- Updated dependencies [a8ded17]
- Updated dependencies [4278907]
  - @maroonedsoftware/authentication@7.0.0

## 0.10.4

### Patch Changes

- Updated dependencies [77c2098]
  - @maroonedsoftware/authentication@6.11.0

## 0.10.3

### Patch Changes

- Updated dependencies [8153a7a]
  - @maroonedsoftware/authentication@6.10.1

## 0.10.2

### Patch Changes

- Updated dependencies [a2da287]
  - @maroonedsoftware/authentication@6.10.0

## 0.10.1

### Patch Changes

- Updated dependencies [46a118f]
- Updated dependencies [90f4cbd]
  - @maroonedsoftware/authentication@6.9.0

## 0.10.0

### Minor Changes

- bc3b009: A tool can now ask the person a question mid call. In a stateful session whose client declared form elicitation, `McpToolContext.elicit(params, { timeoutMs })` sends `elicitation/create` on the tool call's own response stream and resolves with the answer; it is absent in stateless mode and for a client that did not declare it, and `mcpElicitationSupport(context)` says which. The wait does not count against `requestTimeoutMs`.

  Stateful sessions are safer to run: a session id the registry does not hold is answered `404 Session not found` (`-32001`) rather than 400, so a client re-initializes after a restart; a session is bound to the authentication subject that opened it and answers 404 to anybody else; and a session idle past the new `sessionIdleTimeoutMs` (default 30 minutes) is closed, never while a request is in flight.

## 0.9.0

### Minor Changes

- cb2d3d9: Add `capToolResults(tools, { maxChars })` and `CappedToolHandler`, which cut a tool result whose text runs past `maxChars` and end it with `… [cut at N of M characters: ask for less: a narrower search or filter, a smaller limit, or the next page]`, so the model narrows its call instead of answering from part of the data. A cut result drops `structuredContent`, and is marked `isError` when the tool declares an `outputSchema`. A result within the cap is returned unchanged.
- 54bd579: A `tools/call` naming an unregistered tool now returns a tool result with `isError: true` instead of a JSON-RPC error. Its text names the tool and up to three of the closest tools this client was listed (sharing an underscore-separated word with the guess, or a few edits away), so the model can retry with a real name. The matching is exported as `closestMcpNames`, with `unknownMcpToolMessage` and `MCP_CLOSEST_NAMES_LIMIT`.

## 0.8.1

### Patch Changes

- 81615ac: Correct the published AGENTS.md guides against the source: fix snippets that did not compile, remove exports that do not exist, add missing ones, and bring the dependency lines in line with each package.json. No runtime change.
- Updated dependencies [81615ac]
  - @maroonedsoftware/authentication@6.8.1
  - @maroonedsoftware/cache@0.6.1
  - @maroonedsoftware/errors@1.9.2
  - @maroonedsoftware/logger@1.1.10
  - @maroonedsoftware/policies@0.6.10

## 0.8.0

### Minor Changes

- 11ae01e: Add optional `icons` and `websiteUrl` to `McpConfig`, advertised in `serverInfo` during `initialize`. Omitted when unset.

## 0.7.8

### Patch Changes

- Updated dependencies [0345392]
  - @maroonedsoftware/authentication@6.8.0

## 0.7.7

### Patch Changes

- 022e1f3: `McpHelpToolHandler` now advertises `annotations: { readOnlyHint: true }`, so clients treat calling the help tool as a read rather than a write.

## 0.7.6

### Patch Changes

- Updated dependencies [6993312]
- Updated dependencies [4500bab]
- Updated dependencies [691b176]
- Updated dependencies [ab5d46d]
- Updated dependencies [6d74f67]
- Updated dependencies [44cbc0e]
- Updated dependencies [a3205b1]
- Updated dependencies [9c62bf3]
- Updated dependencies [df15d43]
  - @maroonedsoftware/authentication@6.7.0
  - @maroonedsoftware/cache@0.6.0

## 0.7.5

### Patch Changes

- Updated dependencies [bafd84f]
  - @maroonedsoftware/authentication@6.6.0

## 0.7.4

### Patch Changes

- Updated dependencies [42100e9]
  - @maroonedsoftware/authentication@6.5.0

## 0.7.3

### Patch Changes

- Updated dependencies [d5d8c23]
  - @maroonedsoftware/authentication@6.4.0

## 0.7.2

### Patch Changes

- Updated dependencies [b0c037e]
  - @maroonedsoftware/authentication@6.3.1

## 0.7.1

### Patch Changes

- Updated dependencies [f5414a9]
  - @maroonedsoftware/authentication@6.3.0

## 0.7.0

### Minor Changes

- 8f4e882: Serve MCP Apps (MCP UI). `withMcpUi(tool, { resourceUri, visibility })` links a tool to a `ui://` resource, and `McpUiResource` is a base class that serves the app HTML with the `text/html;profile=mcp-app` MIME type and `_meta.ui` (CSP, permissions, domain, border). Handlers read `mcpUiSupport(context)` to tell whether the client renders apps: the context now carries the `clientCapabilities` negotiated in a stateful session (`'unknown'` in stateless mode). The server advertises the `io.modelcontextprotocol/ui` extension when any tool or resource carries UI, and in a stateful session a client without the extension gets listings with app-only tools, `_meta.ui`, and `ui://` resources left out.

## 0.6.0

### Minor Changes

- 77eb1f9: Add `McpHelpToolHandler`, an opt-in tool that answers with an overview followed by every other registered tool and its description. A tool is the one channel every MCP client exposes, so it covers clients that ignore server `instructions`. Its `overview` takes the same `McpInstructions` as the dispatcher, resolved on every call, so it can reflect the caller's current role where `instructions` is fixed at `initialize`. Register it in the map it lists; the name defaults to `help`.
- b431128: `McpDispatcher.dispatch` and `dispatchStateful` take an optional `{ instructions }` that overrides `McpConfig.instructions` for that call. It is fixed text or a function of the request context (`McpInstructions`), so one container can serve a different welcome per endpoint, or tailor it to the caller's `authenticationSession`. The function runs only for an `initialize` message, and in stateful mode the session keeps its answer. Returning `undefined` falls back to the configured text; `''` sends none. `McpServerFactory.create` and `McpSessionRegistry.handle` take the matching optional argument. Existing calls are unchanged.
- b4a96b2: Serve MCP prompts. `McpPromptHandler` (`definition` plus `get(args, context)`) and its `McpPromptHandlerMap` DI token mirror the tool and resource handlers: `prompts/list` is memoized at construction, `prompts/get` runs inside the request context with a per-prompt `McpPromptContext` (`context.forPrompt(name, signal)`), and the `prompts` capability is advertised only when the map is non-empty. `McpHelpToolHandler` takes an optional `prompts` map and lists them after the tools.

  **Wiring change:** `McpServerFactory` now injects `McpPromptHandlerMap`, so a container must register it, even empty: `registry.register(McpPromptHandlerMap).useMap(McpPromptHandlerMap)`. Code constructing the factory by hand passes the prompt map after the resource map.

- d4c0eb0: `McpConfig` gains an optional `instructions` string, sent to clients as `instructions` in the `initialize` result. Clients that honour it (Claude among them) put it in the model's context as soon as the server is attached, which makes it the place to say what the server is for and how its tools fit together. Omitted from `initialize` when unset or blank, exactly as before.

## 0.5.1

### Patch Changes

- Updated dependencies [ba6e34c]
  - @maroonedsoftware/authentication@6.2.0

## 0.5.0

### Minor Changes

- 88a601e: A failed tool call can be explained to the model instead of failing the protocol.

  - `ExplainedToolHandler` wraps a tool, and `explainToolErrors(map)` wraps every tool in a `McpToolHandlerMap`. A thrown `HttpError` becomes a tool result with `isError: true`:
    - 400/422 list each invalid or missing field by path (without a `body.`/`query.` prefix), then ask the model to get these from the user and call again.
    - 401/403 say the caller is not allowed, naming the scope of an `insufficient_scope` `WWW-Authenticate` challenge.
    - 404/409 relay the message.
    - Any other status gets a generic failure, never the internal message, and is logged at `error` on `context.logger`.
  - Anything that is not an `HttpError` is rethrown, as before.

- 179f5bd: MCP handlers can reach the request's scoped DI container.

  - `McpContextBase` gains `container?: Container`, and `createMcpRequestContext` carries it onto the request, tool, and resource contexts. Pass `ctx.container` (Koa) or `request.container` (Fastify) when building the context, and resolve request-scoped services from `context.container` inside a handler.

## 0.4.0

### Minor Changes

- 96f9d26: `McpAuthenticationHandler` no longer logs when a bearer token does not match. Behind `ChainedAuthenticationHandler` every JWT-bearing request reaches it, so the line fired on every request; the chain now logs once when no handler accepts the credential. The handler no longer injects a `Logger`, so code that constructs it by hand drops the second constructor argument. DI registration is unchanged.

### Patch Changes

- Updated dependencies [9485c54]
  - @maroonedsoftware/authentication@6.1.0

## 0.3.6

### Patch Changes

- Updated dependencies [bb822a2]
  - @maroonedsoftware/authentication@6.0.0

## 0.3.5

### Patch Changes

- Updated dependencies [bf6a68e]
- Updated dependencies [46cda6c]
- Updated dependencies [0075839]
- Updated dependencies [fa8d93e]
  - @maroonedsoftware/authentication@5.1.0

## 0.3.4

### Patch Changes

- Updated dependencies [a0f814a]
- Updated dependencies [182ea35]
- Updated dependencies [2ff613e]
- Updated dependencies [2344d46]
- Updated dependencies [b4cfb8a]
  - @maroonedsoftware/authentication@5.0.0

## 0.3.3

### Patch Changes

- Updated dependencies [e60c8c2]
- Updated dependencies [d544318]
- Updated dependencies [a9bf137]
  - @maroonedsoftware/authentication@4.34.0

## 0.3.2

### Patch Changes

- Updated dependencies [e1ef261]
- Updated dependencies [8a6163c]
- Updated dependencies [7b77bae]
- Updated dependencies [18c6070]
- Updated dependencies [6a0c667]
- Updated dependencies [bec7f86]
  - @maroonedsoftware/authentication@4.33.0

## 0.3.1

### Patch Changes

- Updated dependencies [5061396]
  - @maroonedsoftware/authentication@4.32.0

## 0.3.0

### Minor Changes

- 87ec6c3: Add `McpAuthenticationHandler`, so the MCP shared bearer token resolves an `AuthenticationSession`
  and the endpoint authenticates through the same stack as every other route.

  This fixes a real incompatibility. `authenticationPlugin` (fastify) and `authenticationMiddleware`
  (koa) hand the `Authorization` header to `AuthenticationSchemeHandler` and then delete it from the
  request, keeping only the resolved session. The existing MCP auth path re-reads that header
  (`McpAuthPolicy` via `assertMcpAuth` or `requireSignature`), so it saw nothing and denied every
  request on any server using the default plugin or middleware stack. The two were mutually exclusive.

  Register the handler under the `bearer` scheme, through `ChainedAuthenticationHandler` when the
  server also serves JWT bearer traffic:

  ```ts
  registry.register(McpAuthenticationHandler).useClass(McpAuthenticationHandler).asSingleton();
  registry.register(AuthenticationHandlerChain).useArray(AuthenticationHandlerChain).push(McpAuthenticationHandler).push(JwtAuthenticationHandler);
  registry.register(ChainedAuthenticationHandler).useClass(ChainedAuthenticationHandler).asSingleton();
  registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('bearer', ChainedAuthenticationHandler);
  ```

  The session it mints is honest about being a shared secret rather than dressed up as a user session.
  `factors` is empty, because no `AuthenticationFactorMethod` describes a static token — which means
  `requirePolicy()`'s default MFA gate rejects it, so mount the MCP route with `{ policy: false }`.
  `sessionToken` is a fresh random value per request, never the bearer token, so the credential cannot
  leak through anything that logs a session and nothing mistakes it for a stored, revocable key. The
  lifetime is the request's. `claims.mcp` marks the session so an app's policy override can recognise
  it.

  Misconfiguration throws rather than declining: a blank `bearerToken`, or no token without
  `allowUnauthenticated`, is the server's fault and surfaces as a 500. A token mismatch declines
  quietly, logged at `debug`, since behind a chain this handler sees every bearer request.

  Also new: `McpConfig.subject` names the client on the session (default `MCP_DEFAULT_SUBJECT`,
  `'mcp'`), and `compareMcpToken` exposes the constant-time comparison at the token level, for callers
  handed the credential already separated from its scheme.

  `requireMcpPolicy(context, policies, options?)` collapses the per-tool session-plus-assert pair that
  every gated handler was writing by hand. It narrows the session (401), asserts the policy against it
  (403), and returns the session. `policy` defaults to `false` — session only — rather than to
  `MFA_SATISFIED_POLICY` as the HTTP `requirePolicy()` does, precisely because the scaffold session has
  no factors. It takes a `PolicyService` rather than a `Container`, since a handler context is
  transport-neutral and carries no injectkit types while handlers are `@Injectable()`.

  **Deprecated:** the header-reading path shipped in 0.2.0, all still functional and removed in a later
  major —
  `assertMcpAuth`, `McpAuthPolicy`, `MCP_AUTH_POLICY`, `McpAuthPolicyContext`, `verifyMcpBearer`,
  `VerifyMcpBearerInput`, `McpAuthInfo`, `McpAuthOptions`, `MCP_AUTHORIZATION_HEADER`, and
  `McpContextBase.auth`. Two reasons. It cannot see the `Authorization` header behind the
  authentication stack, as above; and it carries a second identity model, `context.auth`, alongside
  `context.authenticationSession`, so a handler reading the wrong one fails open or closed depending on
  how the route was wired. The replacement for each is `McpAuthenticationHandler` plus
  `authenticationSession`; for `verifyMcpBearer` specifically it is `compareMcpToken` and
  `isBlankBearerToken`, which is what the handler uses.

### Patch Changes

- Updated dependencies [892a28b]
- Updated dependencies [b2c37da]
  - @maroonedsoftware/authentication@4.31.0

## 0.2.0

### Minor Changes

- 998a767: Carry the ServerKit authentication session into MCP handler contexts.
  `createMcpRequestContext` accepts `authenticationSession`, and `McpRequestContext`,
  `McpToolContext`, and `McpResourceContext` all expose it, so a tool or resource handler can
  evaluate a policy for the caller instead of relying solely on the guard mounted on the route.
  Build the context from `ctx.requestId`, `ctx.logger`, and `ctx.authenticationSession` (Koa) or the
  same three fields on `request` (Fastify). The field is optional, so existing wiring is unchanged.
  Note it is unrelated to the MCP transport session behind `Mcp-Session-Id`.

  Add `requireMcpAuthenticationSession(context)`, which narrows a handler context to an authenticated
  `AuthenticationSession` or throws 401, mirroring the session check in Koa's `requirePolicy`. A tool
  generated from an operation that declares a policy calls it and then
  `PolicyService.assert(policy, { session })`, so the tool enforces the same rule as its HTTP route
  rather than relying on the guard mounted on `POST /mcp`.

  Forward the SDK's per-request abort signal to handlers, combined with `McpConfig.requestTimeoutMs`.
  `context.signal` was previously always `undefined` despite being documented, and `requestTimeoutMs`
  was declared but never read, so neither client cancellation nor the configured timeout could stop a
  handler. Both now abort the signal a handler receives. Cancellation stays cooperative: a handler
  that does not forward the signal still runs to completion. `MCP_DEFAULT_REQUEST_TIMEOUT_MS` moved
  from the dispatcher module to the config module, next to the field it documents; the exported name
  is unchanged.

  Populate `context.auth`. `McpAuthPolicy` used to verify the bearer token and discard the
  `McpAuthInfo` it produced, so the field was never set by any bundled wiring. The policy context now
  carries an optional `onResolved` callback the policy invokes with the identity it resolved, and the
  new `assertMcpAuth(container, getHeader)` gates a route on `MCP_AUTH_POLICY` and returns that
  identity for `createMcpRequestContext`. It replaces `requireSignature` on the MCP route when a
  handler needs `context.auth`; `requireSignature` still works where it does not. A policy subclass
  that swaps the static token for real validation should call `onResolved` with its claims.

  Extract `McpContextBase`, the request-scoped fields `McpRequestContext`, `McpToolContext`, and
  `McpResourceContext` all carry, and have the three extend it. `CreateMcpRequestContextInput` is now
  an alias for it, since the factory takes exactly those fields. This is a type-authoring change with
  no effect on consumers, TypeScript being structural: the three context types resolve to the same
  shapes they had before. It means the next request-scoped value is declared once rather than four
  times.

  Stop a blank `McpConfig.bearerToken` from silently opening the MCP endpoint. `McpAuthPolicy` tested
  the configured token for falsiness, so an empty or whitespace-only string, typically a blank
  environment variable, took the same branch as leaving the key out and allowed every request. An
  unset token still means "intentionally open" and allows; a configured-but-blank one now throws as
  the server misconfiguration it is. `verifyMcpBearer` rejects a blank `expectedToken` the same way,
  with `internalDetails.kind` of `misconfiguration` rather than an authentication reason code, since
  no credential can satisfy it. The new `isBlankBearerToken` predicate exposes the distinction for
  consumers validating their own config at bootstrap.

  **Breaking:** running the MCP endpoint with no authentication now has to be stated in config.
  `McpAuthPolicy` previously allowed every request when `McpConfig.bearerToken` was unset, so an
  endpoint could be wide open because a key was missing, which is invisible to anyone reviewing the
  config. It now throws unless the config says something definite: a `bearerToken` to enforce, or the
  new `allowUnauthenticated: true` to run with none. Setting both enforces the token. Existing
  deployments that configure a token are unaffected. A setup that relied on the old tokenless
  default, typically local development, needs `allowUnauthenticated: true` added, and
  `McpAuthOptions` widens to include the flag. The check runs on the first MCP request rather than at
  boot, since the package has no module lifecycle and validating in the dispatcher would wrongly
  refuse to boot a server that swapped in its own auth policy.

  Correct the signature of `isBlankBearerToken`, which shipped in this same release as a
  `bearerToken is string` type predicate. That is true of the blank case, so ruling blank out and
  then `undefined` narrowed a perfectly good token to `never`. It compiled only because `never` is
  assignable to everything. It returns a plain `boolean` now, and a typed test pins the narrowing.

## 0.1.13

### Patch Changes

- 0dd2dbb: Correct the JSDoc naming where a Fastify app's parsed JSON body comes from. It is now the ordinary
  `request.body`, populated by the Fastify adapter's `bodyParserPlugin`, rather than
  `request.parsedBody`. No runtime change.

## 0.1.12

### Patch Changes

- 7741b47: Fix the Koa route example in the MCP docs: it read the request payload from `ctx.request.body`, which ServerKit never populates, and omitted the `bodyParserMiddleware` call that actually fills `ctx.parsedBody` and `ctx.rawBody`. The example now parses the body and dispatches `ctx.parsedBody` in both session modes.

## 0.1.11

### Patch Changes

- Updated dependencies [97a75be]
  - @maroonedsoftware/errors@1.9.1
  - @maroonedsoftware/policies@0.6.9

## 0.1.10

### Patch Changes

- d0264f8: Fix handler-map wiring examples to use `useMap` instead of resolving handlers from a container that
  does not exist yet.

  The examples built each map eagerly — `map.set('key', container.get(Handler))` followed by
  `registry.register(Map).useValue(map)` — which reads as if a built container were available inside
  the composition root, before `build()` has been called. They now use injectkit's `useMap`, which
  takes handler _tokens_ and resolves them when the container is built:

  ```ts
  registry.register(SearchDocsTool).useClass(SearchDocsTool).asSingleton();
  registry.register(McpToolHandlerMap).useMap(McpToolHandlerMap).set('search_docs', SearchDocsTool);
  ```

  The examples now also register each handler class explicitly. Auto-registration of `@Injectable()`
  classes is off by default, so omitting that step fails the build with
  `Missing dependencies for <Map>: <Handler>` — a step the old `container.get` form hid.

  Also corrects `.useMap()` to `.useMap(MapClass)` and `.add(key, token)` to `.set(key, token)` in the
  `koa` and `authentication` examples, switches the `PolicyRegistryMap` example to `useFactory` (it
  maps to policy _tokens_, so `useMap` does not apply), and lowercases the `AuthenticationHandlerMap`
  key in koa's example, since the scheme handler lowercases before lookup and `'Bearer'` never matched.

  Docs only, no runtime change.

- cc6d2d6: Fix DI registration examples in READMEs and JSDoc to use the real injectkit API.

  The examples showed `container.register(Token, { useValue: value })`, which does not exist:
  injectkit's `Container` has no `register` method, and registration is fluent off the registry.
  Every occurrence now reads `registry.register(Token).useValue(value)`, matching each package's
  `AGENTS.md` and the wiring used in the test suites. Docs only, no runtime change.

## 0.1.9

### Patch Changes

- Updated dependencies [8557da7]
  - @maroonedsoftware/policies@0.6.8

## 0.1.8

### Patch Changes

- 7587006: Update runtime dependency ranges across the workspace (injectkit ^1.7.1, zod ^4.5.4, deepmerge-ts ^8, raw-body ^4, qs ^6.16, kysely ^0.29.5, pg ^8.23, @modelcontextprotocol/sdk ^1.30, @fastify/busboy ^3.2.2, and related minors).
- Updated dependencies [7587006]
- Updated dependencies [7587006]
  - @maroonedsoftware/cache@0.5.0
  - @maroonedsoftware/logger@1.1.9
  - @maroonedsoftware/policies@0.6.7

## 0.1.7

### Patch Changes

- Updated dependencies [e2e968d]
  - @maroonedsoftware/errors@1.9.0
  - @maroonedsoftware/policies@0.6.6

## 0.1.6

### Patch Changes

- be035ce: Ship the MIT LICENSE file in the published package tarball, and link to it from the README.
- Updated dependencies [be035ce]
  - @maroonedsoftware/cache@0.4.5
  - @maroonedsoftware/errors@1.8.5
  - @maroonedsoftware/logger@1.1.8
  - @maroonedsoftware/policies@0.6.5

## 0.1.5

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/cache@0.4.4
  - @maroonedsoftware/errors@1.8.4
  - @maroonedsoftware/logger@1.1.7
  - @maroonedsoftware/policies@0.6.4

## 0.1.4

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/cache@0.4.3
  - @maroonedsoftware/errors@1.8.3
  - @maroonedsoftware/logger@1.1.6
  - @maroonedsoftware/policies@0.6.3

## 0.1.3

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/cache@0.4.2
  - @maroonedsoftware/errors@1.8.2
  - @maroonedsoftware/logger@1.1.5
  - @maroonedsoftware/policies@0.6.2

## 0.1.2

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies [2a2bcf4]
- Updated dependencies
  - @maroonedsoftware/cache@0.4.1
  - @maroonedsoftware/errors@1.8.1
  - @maroonedsoftware/logger@1.1.4
  - @maroonedsoftware/policies@0.6.1

## 0.1.1

### Patch Changes

- Updated dependencies [b7e1163]
  - @maroonedsoftware/policies@0.6.0

## 0.1.0

### Minor Changes

- b27b697: Add `@maroonedsoftware/mcp`: Model Context Protocol server support that wraps the official SDK behind ServerKit's DI/Koa patterns. Register tools and resources as `@Injectable()` handler maps and serve them through `McpDispatcher` over Streamable HTTP, with stateless (default) and stateful session modes, `AsyncLocalStorage`-backed request context, and bearer auth as a `@maroonedsoftware/policies` policy.
