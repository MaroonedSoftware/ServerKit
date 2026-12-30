# AGENTS.md — @maroonedsoftware/mcp

Machine-oriented guide for AI agents. Human prose and long-form examples live in [README.md](./README.md).
Repo-wide conventions live in the [root AGENTS.md](../../AGENTS.md).

## Purpose

Serve the Model Context Protocol from a ServerKit app. The official
`@modelcontextprotocol/sdk` low-level `Server` is wrapped behind a DI-registered dispatcher: tools
and resources are `@Injectable()` handlers registered in maps at bootstrap, request-scoped state
travels through `AsyncLocalStorage` rather than closures, and bearer auth is expressed as an
`AuthenticationHandler`, so an MCP caller arrives at a tool as an ordinary `AuthenticationSession`.
Stateless is the default; stateful (`Mcp-Session-Id`, SSE, server-initiated messages) is opt-in.

Reach for this to expose your app's capabilities to an MCP client. Do **not** expect an MCP
_client_ — this is server-side only. And note that the bundled auth is scaffold-grade: a single
static shared token.

## Install

```bash
pnpm add @maroonedsoftware/mcp @modelcontextprotocol/sdk
```

Runtime dependencies: `@maroonedsoftware/authentication`, `@maroonedsoftware/errors`,
`@maroonedsoftware/logger`, `@maroonedsoftware/policies`, `@modelcontextprotocol/sdk`,
`injectkit`, `luxon`. Optional peer: `@maroonedsoftware/cache` (for externalising session/event state in
stateful mode).

## Position in the graph

- **Depends on:** `authentication`, `errors`, `logger`, `policies`. `cache` is an **optional** peer.
- **Depended on by:** nothing internal. It is a leaf that applications wire up directly.
- **Subpath exports:** none. `exports` maps only `.` and `./package.json`.

**Deliberately not a dependency: `koa` or `fastify`.** The package is transport-neutral. Your route
extracts the request, builds an `McpRequestContext`, and calls the dispatcher. Authentication needs
no adapter either: `McpAuthenticationHandler` implements the `authentication` package's
`AuthenticationHandler`, which both adapters already drive through `AuthenticationSchemeHandler`.

The deprecated `McpAuthPolicyContext` is _structurally_ compatible with koa's
`SignaturePolicyContext<McpAuthOptions>`, which is what let koa's `requireSignature` drive MCP bearer
auth without either package depending on the other. That trick is no longer the recommended path —
it reads the `Authorization` header, which the authentication stack deletes.

## API surface

### Config and errors

| Export                                | Kind                       | Shape                                                                                                                                                                                                              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `McpConfig`                           | interface + abstract class | `{ serverName, version, icons?, websiteUrl?, instructions?, sessionMode?, bearerToken?, allowUnauthenticated?, subject?, requestTimeoutMs?, sessionIdleTimeoutMs?, maxSessions?, allowedHosts?, allowedOrigins? }` | Declaration-merged so one symbol is type and DI token. `icons` and `websiteUrl` are advertised in `serverInfo`, omitted when unset; prefer an `https` icon URL to a `data:` URI. `instructions` is sent in the `initialize` result; `requestTimeoutMs` aborts `context.signal`; `subject` names the MCP client on the session; `sessionIdleTimeoutMs` closes idle stateful sessions and `maxSessions` caps them; `allowedHosts` / `allowedOrigins` are answered 403 when not matched. |
| `McpSessionMode`                      | type                       | `'stateless' \| 'stateful'`                                                                                                                                                                                        | Default `'stateless'`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `MCP_DEFAULT_SESSION_IDLE_TIMEOUT_MS` | constant                   | `1_800_000`                                                                                                                                                                                                        | Applied when `sessionIdleTimeoutMs` is unset.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `MCP_DEFAULT_MAX_SESSIONS`            | constant                   | `1_000`                                                                                                                                                                                                            | Applied when `maxSessions` is unset.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `MCP_DEFAULT_REQUEST_TIMEOUT_MS`      | constant                   | `30_000`                                                                                                                                                                                                           | Applied when `requestTimeoutMs` is unset.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `McpError`                            | class                      | `extends ServerkitError`                                                                                                                                                                                           | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `IsMcpError`                          | type guard                 | `(error: unknown) => error is McpError`                                                                                                                                                                            | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### Instructions

| Export                   | Kind      | Shape                                                                                                   | Notes                                                                                                                                                                    |
| ------------------------ | --------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `McpInstructions`        | type      | `string \| ((context: McpContextBase) => string \| undefined \| Promise<string \| undefined>)`          | Fixed text or a resolver of the caller. `undefined` falls back to `McpConfig.instructions`; `''` sends none.                                                             |
| `McpHeaderAccessor`      | type      | `(name: string) => string \| undefined`                                                                 | Case-insensitive header reader.                                                                                                                                          |
| `McpDispatchOptions`     | interface | `{ instructions?: McpInstructions; getHeader?: McpHeaderAccessor }`                                     | Last argument of `dispatch` / `dispatchStateful`. Per-endpoint or per-caller text without a container of its own. `getHeader` lets `dispatch` check `Host` and `Origin`. |
| `resolveMcpInstructions` | function  | `(instructions: McpInstructions \| undefined, context: McpContextBase) => Promise<string \| undefined>` | What the dispatcher calls. Exported so a tool can render the same text.                                                                                                  |

### Auth

| Export                            | Kind      | Shape                                                                                                          | Notes                                                                                                                            |
| --------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `McpAuthenticationHandler`        | class     | `@Injectable() implements AuthenticationHandler`                                                               | **How you authenticate.** Resolves the shared token into an `AuthenticationSession`. Register under `bearer`.                    |
| `MCP_DEFAULT_SUBJECT`             | constant  | `'mcp'`                                                                                                        | `session.subject` when `McpConfig.subject` is unset.                                                                             |
| `compareMcpToken`                 | function  | `(provided: string, expected: string) => boolean`                                                              | Constant-time, with the length guard. Blank either side is `false`.                                                              |
| `isBlankBearerToken`              | function  | `(bearerToken: string \| undefined) => boolean`                                                                | `true` only when a token was configured **and** is blank. `undefined` needs `allowUnauthenticated`; blank is refused either way. |
| `requireMcpPolicy`                | function  | `(context, policies: PolicyService, options?: { policy?: string \| false }) => Promise<AuthenticationSession>` | **The per-tool guard.** Session plus optional policy. `policy` defaults to `false` — see Gotchas.                                |
| `RequireMcpPolicyOptions`         | interface | `{ policy?: string \| false }`                                                                                 | Pass `MFA_SATISFIED_POLICY` to mirror the HTTP `requirePolicy()` default.                                                        |
| `requireMcpAuthenticationSession` | function  | `(context: McpAuthenticatedContext) => AuthenticationSession`                                                  | Narrows a handler context or **throws** 401. Treats a missing session as unauthenticated. `requireMcpPolicy` wraps it.           |
| `McpAuthenticatedContext`         | type      | `{ authenticationSession?: AuthenticationSession }`                                                            | Structural, so a tool, resource, or request context all satisfy it.                                                              |
| `McpAuthFailureReason`            | type      | `'missing_token' \| 'invalid_token'`                                                                           | Lands in `internalDetails.reason`.                                                                                               |

#### Deprecated: the header-reading path

All still functional, all removed in a later major. They re-read the `Authorization` header, which
`authenticationPlugin` / `authenticationMiddleware` delete once `AuthenticationSchemeHandler` has
resolved it — so this path only works on a server with no authentication stack, and it carries a
second identity model (`context.auth`) alongside `context.authenticationSession`.

| Export                     | Kind      | Shape                                                                                                      | Replacement                                  |
| -------------------------- | --------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `assertMcpAuth`            | function  | `(container, getHeader) => Promise<McpAuthInfo \| undefined>`                                              | `McpAuthenticationHandler` + `requirePolicy` |
| `McpAuthPolicy`            | class     | `extends Policy<McpAuthPolicyContext>`                                                                     | `McpAuthenticationHandler`                   |
| `MCP_AUTH_POLICY`          | constant  | `'mcp.auth.valid'`                                                                                         | —                                            |
| `McpAuthPolicyContext`     | interface | `{ getHeader: (name) => string; options: McpAuthOptions; rawBody?: unknown; onResolved?: (auth) => void }` | —                                            |
| `verifyMcpBearer`          | function  | `(input: VerifyMcpBearerInput) => McpAuthInfo`                                                             | `compareMcpToken` + `isBlankBearerToken`     |
| `VerifyMcpBearerInput`     | type      | `{ authorization: string \| undefined; expectedToken: string }`                                            | —                                            |
| `McpAuthInfo`              | interface | `{ token: string; subject?: string; scopes?: string[] }`                                                   | `AuthenticationSession`                      |
| `McpAuthOptions`           | type      | `Pick<McpConfig, 'bearerToken' \| 'allowUnauthenticated'>`                                                 | `McpConfig`                                  |
| `MCP_AUTHORIZATION_HEADER` | constant  | `'Authorization'`                                                                                          | —                                            |
| `McpContextBase.auth`      | field     | `McpAuthInfo \| undefined`                                                                                 | `McpContextBase.authenticationSession`       |

### Request context

All three context types extend one base, so a new request-scoped value is declared once.

| Export                         | Kind      | Shape                                                                                                                                                                      | Notes                                                                                                                                                                                             |
| ------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `McpContextBase`               | interface | `{ requestId: string; logger: Logger; auth?: McpAuthInfo; authenticationSession?: AuthenticationSession; container?: Container; clientCapabilities?: ClientCapabilities }` | The shared half of all three contexts. Add new fields **here**. `container` is the request-scoped injectkit container. `clientCapabilities` is set by the session registry in stateful mode only. |
| `McpRequestContext`            | interface | `McpContextBase & { forTool(name, signal?), forResource(uri, signal?), forPrompt(name, signal?) }`                                                                         | Transport-neutral: no koa or fastify types. The injectkit `Container` is DI, not transport.                                                                                                       |
| `McpToolContext`               | interface | `McpContextBase & { toolName, signal?, elicit?: McpElicit }`                                                                                                               | What a tool handler receives. `elicit` is present only in a stateful session whose client declared form elicitation.                                                                              |
| `McpResourceContext`           | interface | `McpContextBase & { uri, signal? }`                                                                                                                                        | What a resource handler receives.                                                                                                                                                                 |
| `McpPromptContext`             | interface | `McpContextBase & { promptName, signal? }`                                                                                                                                 | What a prompt handler receives.                                                                                                                                                                   |
| `createMcpRequestContext`      | function  | `(input: CreateMcpRequestContextInput) => McpRequestContext`                                                                                                               | Build it from `ctx` in your route.                                                                                                                                                                |
| `CreateMcpRequestContextInput` | type      | Alias for `McpContextBase`                                                                                                                                                 | The factory takes exactly the shared fields.                                                                                                                                                      |
| `mcpContext`                   | constant  | `AsyncLocalStorage<McpRequestContext>`                                                                                                                                     | Set by the dispatcher. **Handlers never read it directly.**                                                                                                                                       |

### Handlers

| Export                              | Kind      | Shape                                                                                                                          | Notes                                                                                                                                                                                                                                                        |
| ----------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `McpToolHandler`                    | interface | `{ readonly definition: Tool; handle(args: Record<string, unknown>, context: McpToolContext): Promise<CallToolResult> }`       | `definition` must be a stable value.                                                                                                                                                                                                                         |
| `McpToolHandlerMap`                 | class     | `@Injectable() extends Map<string, McpToolHandler>`                                                                            | Keyed by `definition.name`.                                                                                                                                                                                                                                  |
| `ExplainedToolHandler`              | class     | `new ExplainedToolHandler(inner: McpToolHandler)`, implements `McpToolHandler`                                                 | Turns a thrown `HttpError` into `{ isError: true, content: [text] }`. Rethrows anything else.                                                                                                                                                                |
| `explainToolErrors`                 | function  | `(tools: McpToolHandlerMap) => McpToolHandlerMap`                                                                              | Returns a new map with every handler wrapped; the input is untouched.                                                                                                                                                                                        |
| `CappedToolHandler`                 | class     | `new CappedToolHandler(inner: McpToolHandler, { maxChars })`, implements `McpToolHandler`                                      | Cuts text past `maxChars` (summed over text blocks) and appends `… [cut at N of M characters: …]`. Drops `structuredContent` when it cuts; sets `isError` if the tool has an `outputSchema`. Throws `McpError` for a non-positive or non-integer `maxChars`. |
| `capToolResults`                    | function  | `(tools: McpToolHandlerMap, options: McpResultCapOptions) => McpToolHandlerMap`                                                | Returns a new map with every handler wrapped; the input is untouched. Composes with `explainToolErrors` in either order.                                                                                                                                     |
| `McpResultCapOptions`               | interface | `{ maxChars: number }`                                                                                                         | —                                                                                                                                                                                                                                                            |
| `MCP_CUT_HINT`                      | constant  | `string`                                                                                                                       | The text after the counts in the cut marker.                                                                                                                                                                                                                 |
| `closestMcpNames`                   | function  | `(wanted: string, names: Iterable<string>, limit = 3) => string[]`                                                             | Nearest first: names sharing an underscore-separated word, or at most 2 edits (a third of the longer name) away. May be empty.                                                                                                                               |
| `unknownMcpToolMessage`             | function  | `(wanted: string, names: Iterable<string>) => string`                                                                          | The text `tools/call` answers an unregistered name with.                                                                                                                                                                                                     |
| `MCP_CLOSEST_NAMES_LIMIT`           | constant  | `3`                                                                                                                            | —                                                                                                                                                                                                                                                            |
| `McpHelpToolHandler`                | class     | `new McpHelpToolHandler({ tools, overview?, name?, description? })`, implements `McpToolHandler`                               | Opt-in. Answers with `overview` (an `McpInstructions`, resolved per call) and every other tool's name and description. Excludes itself by name. Advertised with `annotations: { readOnlyHint: true }`.                                                       |
| `McpHelpToolOptions`                | interface | `{ tools: McpToolHandlerMap; prompts?: McpPromptHandlerMap; overview?: McpInstructions; name?: string; description?: string }` | Pass the map the tool is registered in. `prompts` are listed after the tools.                                                                                                                                                                                |
| `MCP_DEFAULT_HELP_TOOL_NAME`        | constant  | `'help'`                                                                                                                       | —                                                                                                                                                                                                                                                            |
| `MCP_DEFAULT_HELP_TOOL_DESCRIPTION` | constant  | `string`                                                                                                                       | Tells the model to call it when the user asks what it can do.                                                                                                                                                                                                |
| `McpResourceHandler`                | interface | `{ readonly definition: Resource; read(uri: string, context: McpResourceContext): Promise<ReadResourceResult> }`               | —                                                                                                                                                                                                                                                            |
| `McpResourceHandlerMap`             | class     | `@Injectable() extends Map<string, McpResourceHandler>`                                                                        | Keyed by `definition.uri`. **Exact-URI matching only.**                                                                                                                                                                                                      |
| `McpPromptHandler`                  | interface | `{ readonly definition: Prompt; get(args: Record<string, string>, context: McpPromptContext): Promise<GetPromptResult> }`      | User-picked message templates (slash commands, "+" menu), not model-called.                                                                                                                                                                                  |
| `McpPromptHandlerMap`               | class     | `@Injectable() extends Map<string, McpPromptHandler>`                                                                          | Keyed by `definition.name`. **Must be registered, even empty.**                                                                                                                                                                                              |

### Elicitation

| Export                               | Kind      | Shape                                                                                       | Notes                                                                                                                |
| ------------------------------------ | --------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `McpElicit`                          | type      | `(params: { message; requestedSchema }, options?: { timeoutMs? }) => Promise<ElicitResult>` | Sends `elicitation/create` (form mode) related to the tool call, so it rides that call's SSE stream.                 |
| `McpElicitFormParams`                | type      | `Pick<ElicitRequestFormParams, 'message' \| 'requestedSchema'>`                             | `mode` is always `'form'`.                                                                                           |
| `McpElicitOptions`                   | interface | `{ timeoutMs?: number }`                                                                    | —                                                                                                                    |
| `MCP_DEFAULT_ELICITATION_TIMEOUT_MS` | constant  | `300_000`                                                                                   | How long `elicit` waits for the answer by default.                                                                   |
| `mcpElicitationSupport`              | function  | `(context: McpContextBase) => McpElicitationSupport`                                        | `'supported'`, `'unsupported'` (no capability, or URL mode only), or `'unknown'` (stateless). For wording a refusal. |

### MCP UI (MCP Apps)

| Export                 | Kind           | Shape                                                                                                       | Notes                                                                                                          |
| ---------------------- | -------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `MCP_UI_EXTENSION`     | constant       | `'io.modelcontextprotocol/ui'`                                                                              | Extension key under `capabilities.extensions`.                                                                 |
| `MCP_UI_MIME_TYPE`     | constant       | `'text/html;profile=mcp-app'`                                                                               | Hosts render only resources with this type.                                                                    |
| `MCP_UI_URI_SCHEME`    | constant       | `'ui://'`                                                                                                   | —                                                                                                              |
| `withMcpUi`            | function       | `(tool: Tool, ui: McpUiToolMeta) => Tool`                                                                   | Merges into `_meta.ui`, keeps other `_meta` keys. Throws `McpError` for a non-`ui://` `resourceUri`.           |
| `getMcpUiToolMeta`     | function       | `(tool: Tool) => McpUiToolMeta \| undefined`                                                                | —                                                                                                              |
| `isMcpUiAppOnlyTool`   | function       | `(tool: Tool) => boolean`                                                                                   | `visibility` set and missing `'model'`.                                                                        |
| `assertMcpUiUri`       | function       | `(uri: string) => void`                                                                                     | Throws `McpError` unless the URI starts with `ui://`.                                                          |
| `McpUiResource`        | abstract class | `protected constructor(options: McpUiResourceOptions)`; `protected abstract html(context): Promise<string>` | Implements `McpResourceHandler`. Puts the MIME type and `_meta.ui` on the definition and on the read contents. |
| `McpUiResourceOptions` | interface      | `{ uri; name; title?; description?; ui?: McpUiResourceMeta }`                                               | —                                                                                                              |
| `mcpUiSupport`         | function       | `(context: McpContextBase) => McpUiSupport`                                                                 | `'supported'`, `'unsupported'`, or `'unknown'` (no capabilities, always the case in stateless mode).           |
| `getMcpUiCapability`   | function       | `(context: McpContextBase) => McpUiClientCapability \| undefined`                                           | The `{ mimeTypes }` the client advertised.                                                                     |
| `McpUiToolMeta`        | interface      | `{ resourceUri?: string; visibility?: McpUiVisibility[] }`                                                  | `McpUiVisibility` is `'model' \| 'app'`; omitted means both.                                                   |
| `McpUiResourceMeta`    | interface      | `{ csp?: McpUiCsp; permissions?: McpUiPermissions; domain?: string; prefersBorder?: boolean }`              | `McpUiCsp` has `connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`.                          |

### Server, transport, dispatch

| Export                | Kind  | Shape                                                                                                                       | Notes                                                                                                                                     |
| --------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `McpServerFactory`    | class | `@Injectable()`. `create(instructions?): Server`                                                                            | Memoizes `tools/list`, `resources/list` and `prompts/list` at construction (plus UI-free variants); handlers are stable instance methods. |
| `KoaMcpTransport`     | class | `implements Transport`. `receive(message)`, `response()`                                                                    | Single-exchange transport for **stateless** mode only.                                                                                    |
| `McpSessionRegistry`  | class | `@Injectable()`. `handle(exchange, context, options?)`                                                                      | In-memory `Map` of `Mcp-Session-Id` → `{ server, transport }`.                                                                            |
| `McpStatefulExchange` | type  | `{ req: IncomingMessage; res: ServerResponse; body: unknown; sessionId? }`                                                  | —                                                                                                                                         |
| `McpDispatcher`       | class | `@Injectable()`. `get sessionMode`, `dispatch(message, context, options?)`, `dispatchStateful(exchange, context, options?)` | The single entry point.                                                                                                                   |

`dispatch` returns `undefined` for a notification (no `id`) — the route acks with 202.

## Canonical usage

```typescript
import { Injectable } from 'injectkit';
import {
  McpConfig,
  McpDispatcher,
  McpToolHandlerMap,
  McpPromptHandlerMap,
  McpResourceHandlerMap,
  McpAuthenticationHandler,
  createMcpRequestContext,
  requireMcpPolicy,
  type McpToolHandler,
  type McpToolContext,
} from '@maroonedsoftware/mcp';
import {
  AuthenticationHandlerChain,
  AuthenticationHandlerMap,
  AuthenticationSchemeHandler,
  ChainedAuthenticationHandler,
  JwtAuthenticationHandler,
} from '@maroonedsoftware/authentication';

@Injectable()
class SearchDocsTool implements McpToolHandler {
  readonly definition = {
    name: 'search_docs',
    description: 'Search the documentation',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  } as const;

  constructor(private readonly docs: DocsService) {}

  async handle(args: Record<string, unknown>, context: McpToolContext) {
    const { query } = await parseAndValidate(args, SearchArgs); // validate against inputSchema
    context.logger.info('search_docs', { requestId: context.requestId });
    return { content: [{ type: 'text' as const, text: await this.docs.search(query, { signal: context.signal }) }] };
  }
}

// Composition root
registry.register(SearchDocsTool).useClass(SearchDocsTool).asSingleton();

registry.register(McpToolHandlerMap).useMap(McpToolHandlerMap).set('search_docs', SearchDocsTool);
registry.register(McpResourceHandlerMap).useMap(McpResourceHandlerMap);
registry.register(McpPromptHandlerMap).useMap(McpPromptHandlerMap);
registry.register(McpConfig).useValue(appConfig.getAs<McpConfig>('mcp'));

// Auth: the MCP token is a session source, so it goes through the scheme handler
// like any other credential. Chain it with the JWT handler — `bearer` holds one.
registry.register(McpAuthenticationHandler).useClass(McpAuthenticationHandler).asSingleton();
registry.register(JwtAuthenticationHandler).useClass(JwtAuthenticationHandler).asSingleton();
registry.register(AuthenticationHandlerChain).useArray(AuthenticationHandlerChain).push(McpAuthenticationHandler).push(JwtAuthenticationHandler);
registry.register(ChainedAuthenticationHandler).useClass(ChainedAuthenticationHandler).asSingleton();
registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('bearer', ChainedAuthenticationHandler);
registry.register(AuthenticationSchemeHandler).useClass(AuthenticationSchemeHandler);
```

The route — one shape, both modes. Authentication has already happened by the time it runs:
`authenticationMiddleware` (koa) / `authenticationPlugin` (fastify) resolved the header into
`authenticationSession`, so the route only guards and dispatches. `requirePolicy({ policy: false })`
is the guard: it rejects an unauthenticated caller with 401 but does not apply the MFA policy, which
the scaffold session cannot satisfy.

**Koa.** `bodyParserMiddleware` must run first: it is what populates `ctx.parsedBody` and
`ctx.rawBody`. Koa's own `ctx.request.body` is never populated by ServerKit, so reading it yields
`undefined`.

```typescript
router.post('/mcp', bodyParserMiddleware(['application/json']), requirePolicy({ policy: false }), async ctx => {
  const dispatcher = ctx.container.get(McpDispatcher);
  const context = createMcpRequestContext({
    requestId: ctx.requestId,
    logger: ctx.logger,
    authenticationSession: ctx.authenticationSession,
    container: ctx.container,
  });

  if (dispatcher.sessionMode === 'stateful') {
    ctx.respond = false; // hand the raw response stream to the SDK transport
    await dispatcher.dispatchStateful({ req: ctx.req, res: ctx.res, body: ctx.parsedBody, sessionId: ctx.get('mcp-session-id') }, context);
    return;
  }

  const response = await dispatcher.dispatch(ctx.parsedBody as JSONRPCMessage, context, { getHeader: name => ctx.get(name) });
  if (response) ctx.body = response;
  else ctx.status = 202; // notification — nothing to return
});
```

**Fastify.** Accepted content types go in the route's `config.body`, `requirePolicy` in `onRequest`, and the
parsed payload is on `request.body`.

```typescript
app.post('/mcp', { config: { body: ['application/json'] }, onRequest: [requirePolicy({ policy: false })] }, async (request, reply) => {
  const dispatcher = request.container.get(McpDispatcher);
  const context = createMcpRequestContext({
    requestId: request.requestId,
    logger: request.logger,
    authenticationSession: request.authenticationSession,
    container: request.container,
  });

  if (dispatcher.sessionMode === 'stateful') {
    reply.hijack(); // the SDK transport owns the response
    await dispatcher.dispatchStateful(
      { req: request.raw, res: reply.raw, body: request.body, sessionId: request.headers['mcp-session-id'] as string },
      context,
    );
    return;
  }

  const response = await dispatcher.dispatch(request.body as JSONRPCMessage, context, {
    getHeader: name => request.headers[name]?.toString(),
  });
  if (response) return response;
  reply.status(202);
  return undefined;
});
```

## Rules for generated code

- **Validate `args` against your own `definition.inputSchema`.** The dispatcher passes
  `params.arguments` through raw; the SDK does not validate it for you. Use
  `parseAndValidate` from `@maroonedsoftware/zod`.
- Keep `definition` a stable value on the handler. `tools/list` and `resources/list` are memoized at
  bootstrap, so a definition computed per access is silently ignored after the first read.
- Register handlers in the maps at bootstrap under `definition.name` / `definition.uri`. The maps
  are frozen from the factory's point of view once it is constructed.
- Build the `McpRequestContext` per request from `ctx.requestId`, `ctx.logger`,
  `ctx.authenticationSession`, and `ctx.container`. Never reuse one across requests. On Fastify the
  same values come from `request.requestId`, `request.logger`, `request.authenticationSession`, and
  `request.container`.
- Resolve request-scoped services inside a tool from `context.container`, not from constructor
  injection: handlers are singletons built from the root container.
- Use `context.logger` and `context.requestId` inside handlers, not an injected `Logger`.
- Forward `context.signal` to any async work so client cancellation and the request timeout can
  actually stop it. The signal is the SDK's per-request abort signal combined with
  `McpConfig.requestTimeoutMs`.
- Throw to surface a JSON-RPC error; set `isError: true` on a `CallToolResult` for a tool-level
  failure the **model** should see and can react to. They are different channels.
- Set `ctx.respond = false` before `dispatchStateful` and do not touch `ctx.body` afterwards — the
  SDK transport owns the response.
- Read `dispatcher.sessionMode` rather than duplicating the config check in the route.
- Never set `allowUnauthenticated` in a config that ships. It exists so that running with no
  authentication is a statement in config rather than an omission, which makes it reviewable. In
  handler form it means the handler authenticates nobody, so the `/mcp` route must also be mounted
  **without** `requirePolicy` — otherwise every request is a 401.
- Register `McpAuthenticationHandler` under `bearer`, through `ChainedAuthenticationHandler` when
  the server also serves JWT bearer traffic. Do not reach for the deprecated `assertMcpAuth` /
  `MCP_AUTH_POLICY` path in new code; it cannot see the header behind the auth stack.
- Replace `McpAuthenticationHandler` before production. Write another `AuthenticationHandler` that
  validates a real OAuth access token and put it in the chain; nothing downstream of
  `authenticationSession` changes.
- **A tool whose operation declares a policy must enforce it itself.** The guard on the `/mcp`
  route gates the mount, not the individual tool, so every exposed tool is otherwise callable by
  anyone who clears that one guard. Inject `PolicyService` through the constructor and open
  `handle` with `const session = await requireMcpPolicy(context, this.policies, { policy: policyName });`
  — the same rule the HTTP route evaluates. Omit `policy` to require only a valid session.
- For relationship-based authorization, `@maroonedsoftware/permissions` composes the same way:
  inject the `AuthorizationModel` and `PermissionsTupleRepository` (both singletons), take the
  object id from the tool's own `args`, and use `session.subject` as the subject. Prefer wrapping
  the `check()` call in a policy so HTTP and MCP share one rule.
- Never read `mcpContext` directly from a handler. Use the `McpToolContext` / `McpResourceContext`
  you were handed.
- For an MCP Apps tool, build `definition` with `withMcpUi` and serve the app by subclassing
  `McpUiResource`. Do not hand-write `_meta.ui`, and never emit the deprecated flat
  `_meta["ui/resourceUri"]` key.
- A UI tool still returns meaningful text `content`: the model reads that, and a client without
  MCP Apps sees nothing else. Branch on `mcpUiSupport(context)` to add `structuredContent` for the
  app, treating `'unknown'` like `'supported'`.

## Gotchas

- **`explainToolErrors` only translates `HttpError`.** A 400/422 lists the fields from `details`
  (the `zodErrorDetails` shape, `body.`/`query.` prefixes dropped), a 401/403 says the caller is not
  allowed (naming an `insufficient_scope` scope), a 404/409 relays the message, and every other
  status gets a generic failure logged at `error` on `context.logger`. A plain `Error`, `McpError`, or
  any other `ServerkitError` is rethrown and still surfaces as a JSON-RPC error, so throw `httpError`
  for a failure the model should see. Put nothing secret in a 404/409 message: it reaches the model.
- **An unknown tool name is a tool result, not a protocol error.** `tools/call` with an
  unregistered name returns `{ isError: true }` naming the closest listed tools (`closestMcpNames`),
  and logs at `debug`. A name over 128 characters is cut and not compared. An unknown resource URI or prompt name still throws `McpError`.
- **A cut result has no `structuredContent`.** `capToolResults` drops it rather than send a payload
  the text says was cut, and marks the result `isError` for a tool with an `outputSchema`, because
  clients reject a non-error result from such a tool that lacks `structuredContent`. Set `maxChars`
  above any result a UI tool's app needs whole.
- **The authentication stack deletes the `Authorization` header.** `authenticationPlugin` (fastify)
  and `authenticationMiddleware` (koa) read it, hand it to `AuthenticationSchemeHandler`, and delete
  it from both header views before any route runs — on every route, whitelisted or not. Anything
  re-reading it later sees nothing. This is the single reason the deprecated `assertMcpAuth` /
  `requireSignature` path denies every request behind the default stack, and the reason MCP auth is
  an `AuthenticationHandler` now.
- **The scaffold session has no factors, so `requirePolicy()`'s default rejects it.** A shared token
  satisfies no `AuthenticationFactorMethod`, so `factors` is honestly empty and
  `DefaultMfaSatisfiedPolicy` denies. Mount `/mcp` with `requirePolicy({ policy: false })`, and note
  `requireMcpPolicy` defaults to `policy: false` for the same reason — the opposite of the HTTP
  default. Pass `MFA_SATISFIED_POLICY` explicitly only where callers hold real user sessions.
- **The bundled auth is scaffold-grade, but it is not open by omission.** `McpAuthenticationHandler`
  throws unless the config says something definite: a `bearerToken` to enforce, or
  `allowUnauthenticated: true` to run with none. A missing key and a blank token both fail closed,
  because neither is a decision anyone can be shown to have made. Only `allowUnauthenticated` opts
  in, and it is a name you can grep production config for. A real deployment is still an OAuth 2.0
  resource server validating a JWT; this only stops the accident.
- **The check runs on the first request, not at boot.** The package has no module lifecycle, and
  validating earlier would wrongly refuse to boot a server that swapped in its own handler and
  legitimately has no `bearerToken`. So a misconfigured server starts and fails the first MCP call
  with a 500.
- **Unauthenticated mode resolves nobody, deliberately.** The opted-in branch returns the sentinel
  rather than minting a session. Presenting a token to an endpoint that has none configured proves
  nothing, so a session built from it would hand every caller an authenticated identity. That does
  mean the route cannot carry a session guard in this mode.
- **The session token is not the bearer token.** `McpAuthenticationHandler` mints a fresh random
  `sessionToken` per request, so the credential cannot leak through anything that logs a session,
  and nothing mistakes it for a stored, revocable session key. It references nothing.
- **Chain order does not affect correctness, only work.** Handlers decline by returning the
  sentinel, so a JWT-bearing request reaching `McpAuthenticationHandler` first simply falls through.
  Put the cheaper or more common one first. This is also why a mismatch does not log: behind a
  chain it is the ordinary case. `ChainedAuthenticationHandler` logs at `debug` when no handler
  accepts the credential.
- **Stateful mode requires session affinity.** `McpSessionRegistry` is an in-memory `Map`, so a
  session lives in one process. Behind a load balancer you need sticky routing, or externalised
  session/event state (the SDK's `eventStore`, backed by the optional `@maroonedsoftware/cache`
  peer). Nothing enforces this.
- **`dispatchStateful` in stateless mode only logs a warning** and proceeds. It does not throw, so a
  mis-wired route degrades quietly.
- **`Server` is `@deprecated` in favour of `McpServer`, and staying on it is deliberate.** The SDK's
  note reads "Use `McpServer` instead for the high-level API. Only use `Server` for advanced use
  cases." `McpServer` is a wrapper that holds a `Server` (exposed as `.server`), not a replacement,
  and this package sits on the advanced side of that line. What it gives up by staying low-level:
  automatic input/output validation (documented as the handler's job on `McpToolHandler.handle`),
  `structuredContent` / `outputSchema` handling, prompts and `completion/complete` (not exposed by
  this package at all), and `listChanged` notifications (moot, the handler maps are frozen at
  bootstrap). `@typescript-eslint/no-deprecated` is not enabled in the shared ESLint config, so the
  deprecated import does not fail `build:ci`. Three reasons not to switch:
  1. `McpToolHandler.definition` is the SDK's `Tool` type, so `inputSchema` is JSON Schema.
     `McpServer.registerTool` accepts only zod v3/v4 (`ZodRawShapeCompat | AnySchema`), so switching
     would put zod in the public handler contract and add a zod dependency to this package.
  2. The SDK server is connection-scoped, so `McpServerFactory.create()` runs per request in
     stateless mode. It currently costs a shell plus four `setRequestHandler` calls with both list
     payloads memoized at construction; `McpServer` would cost one `registerTool` /
     `registerResource` per handler per connection and rebuild the lists from zod on every
     `tools/list`.
  3. `McpServer` wants a closure per registered tool, which is exactly what the `AsyncLocalStorage`
     bullet below says not to do.
- **The SDK `Server` is connection-scoped and cannot be a singleton.** It stores its transport and
  per-connection `initialize` state. `McpServerFactory.create()` makes a fresh thin shell per
  connection — do not "optimise" it into a shared instance.
- **`AsyncLocalStorage` is what makes concurrency safe here.** The factory's request handlers are
  stable instance methods that read `mcpContext`, so one set of functions serves every concurrent
  request without capturing any of them. Replacing them with per-request closures would undo the
  design.
- **The request timeout aborts the signal; it does not abandon the handler.** `requestTimeoutMs`
  fires `context.signal`, and nothing races the handler's promise. A handler that ignores the
  signal runs to completion and its result is still returned. Cancellation is cooperative by
  design — the alternative leaks work that keeps running with nobody waiting on it.
- **Closing the connection aborts in-flight signals.** The SDK aborts every outstanding request
  signal on `Server.close()`, which the stateless dispatcher calls right after producing a
  response. Sample `signal.aborted` inside a handler, not after `dispatch` resolves.
- **`McpPromptHandlerMap` is a required registration.** `McpServerFactory` injects it alongside the
  tool and resource maps, so a container without it fails to build. Register it empty when the app
  has no prompts; the `prompts` capability is advertised only when the map is non-empty.
- **Resources are matched by exact URI.** `McpResourceHandlerMap` is a plain `Map.get`. Templated
  resources (`resources/templates`) need the factory extended to match against a template set.
- **`dispatch` returns `undefined` for notifications.** Setting `ctx.body = undefined` yields a 404
  from `errorMiddleware`, not a 202. Branch explicitly.
- **A stateful request with no session that is not an `initialize` gets a raw 400** written directly
  to `res` with JSON-RPC error `-32000`, bypassing `errorMiddleware` entirely. One that names a
  session the registry does not hold, or holds for another `authenticationSession.subject`, gets a
  raw **404** with `-32001` instead, which is the protocol's signal to re-initialize. Sessions are
  bound to the subject that opened them, closed after `sessionIdleTimeoutMs` without a request
  (never while one is in flight), and lost on restart. A POST with no parsed body gets a raw 400
  (`-32700`): mount the body parser, or the SDK would read the body with no size limit.
- **`maxSessions` (1,000) replaces before it refuses.** At the limit a new session closes the
  longest-idle one of the subject holding the most, and only once its `initialize` was accepted. It
  answers 503 when those are all in use, and an open SSE stream is in use. Behind the shared token
  every client is one subject, so raise the limit above the clients you expect at once.
- **Pass `getHeader` to `dispatch`.** Stateless mode sees only the JSON-RPC message, so without it
  `allowedHosts` / `allowedOrigins` cannot be checked: a configured list throws `McpError`, and the
  loopback default for an unauthenticated endpoint only logs a warning. A refusal is
  `httpError(403)` from `dispatch` and a raw 403 (`-32000`) from `dispatchStateful`.
- **An unauthenticated endpoint answers only to loopback by default.** With `allowUnauthenticated`
  and no session, a `Host` or `Origin` that is not this machine gets 403, against DNS rebinding.
  Reaching it by another name (a container, a LAN address) takes that name in `allowedHosts`.
- **`context.auth` (deprecated) is only populated by `assertMcpAuth`.** A route gated with
  `requireSignature` never passes `onResolved`, so the identity is verified and discarded, and
  behind the authentication stack neither can read the header at all. Read
  `context.authenticationSession` instead.
- **An error thrown from a handler becomes a JSON-RPC error on a 200 response.** That covers
  `requireMcpPolicy`'s 401 and `PolicyService.assert`'s 403: the status code and the
  `WWW-Authenticate` header never reach the wire, because the response is an MCP payload, not an
  HTTP error. That is the correct channel for a tool-level failure, but do not expect a client to
  drive re-auth from it. Gate the transport itself on the route for that.
- **The shared token identifies the client, not a user.** `McpAuthenticationHandler` resolves one
  subject (`McpConfig.subject`, default `'mcp'`) for everyone holding the token. Per-tool policies
  run, but they are deciding what that one client may do. For per-user authorization, authenticate
  MCP callers with a subject-resolving handler (JWT) instead.
- **`context.authenticationSession` is the ServerKit auth session, not the MCP transport session.**
  Two unrelated things share the word: `Mcp-Session-Id`, `McpSessionRegistry`, and `sessionMode`
  are the protocol's connection session; `authenticationSession` is who the caller is. A stateful
  MCP session is not evidence of authentication, and a request carrying a session token is not a
  stateful MCP session.
- **`instructions` is a hint, and it is always in context.** `McpConfig.instructions` goes out in
  the `initialize` result, and clients that honour it (Claude does) put it in the model's context
  for every conversation the server is attached to. A client may also ignore or truncate it. Keep
  it short, phrase guidance as "when the user asks about X", and never use it to tell the model to
  call a tool on every first turn. A blank string is treated as unset.
- **Per-caller instructions are text, not access control.** An `McpInstructions` resolver can read
  `authenticationSession` and resolve permission services from `container`, but the result only
  steers the model. Every tool still enforces its own permissions, and the text must not name
  anything the caller is not allowed to know. `tools/list` does not vary by caller identity.
- **MCP UI detection needs stateful mode.** `clientCapabilities` comes from the session's
  `initialize`, so stateless requests see `mcpUiSupport(context) === 'unknown'` and get the full
  listings. In a stateful session, a client without the extension gets `tools/list` minus app-only
  tools and `_meta.ui`, and `resources/list` minus the `ui://` apps. `tools/call` on an app-only
  tool is not blocked server-side; enforcing visibility is the host's job.
- **Elicitation needs stateful mode, and pauses the request timeout.** `context.elicit` is set by
  `McpServerFactory` only when `mcpElicitationSupport(context) === 'supported'`, which stateless mode
  never is: `KoaMcpTransport` takes the first outbound message as the HTTP response, so a question
  sent there would replace the tool result. While `elicit` waits, the `requestTimeoutMs` timer behind
  `context.signal` is paused and resumes with what was left. The answer's `content` is not validated
  against `requestedSchema`. `dispatchStateful` settles only after the tool call answers, so a
  request-scoped transaction around it is held for the whole wait.
- **The session registry rebuilds the context.** To add `clientCapabilities`, it passes your
  context through `createMcpRequestContext`, so only `McpContextBase` fields survive. A hand-built
  `McpRequestContext` with extra members loses them in stateful mode.
- **Instructions are frozen per MCP session.** The resolver runs once, for `initialize`: per
  request in stateless mode only when the message is `initialize`, and once per session in stateful
  mode. A role change mid-session is not reflected, and a client may keep one connection across many
  chats. Put anything that must be current in a tool.
- **The help tool reads the map it lives in.** Build the map in a `useFactory`, then
  `tools.set('help', new McpHelpToolHandler({ tools, overview }))`. Its tool list is built on the
  first call and then kept, which is safe because the map is bootstrap-frozen. Wrap the finished map
  with `explainToolErrors` after adding it, not before. The list covers every tool, whoever asks.
- **Per-user instructions need per-user identity.** Behind `McpAuthenticationHandler` every caller
  is `McpConfig.subject`, so a resolver has no role to branch on. Authenticate with a
  subject-resolving handler (JWT) first.
- **`McpConfig` is declaration-merged** (interface + abstract class), like `Logger` and
  `ServerKitContext`. Do not split it.

## Working inside this package

```
src/
  index.ts                  Barrel
  mcp.config.ts             McpConfig (interface + token), McpSessionMode,
                            MCP_DEFAULT_REQUEST_TIMEOUT_MS
  mcp.request.origin.ts     McpHeaderAccessor; mcpOriginCheck, refusedMcpHeader (internal)
  mcp.instructions.ts       McpInstructions, McpDispatchOptions, resolveMcpInstructions
  mcp.error.ts              McpError, IsMcpError
  mcp.auth.ts               compareMcpToken, isBlankBearerToken, verifyMcpBearer,
                            McpAuthInfo, McpAuthOptions, header constant
  mcp.authentication.handler.ts
                            McpAuthenticationHandler, MCP_DEFAULT_SUBJECT
  mcp.auth.policy.ts        MCP_AUTH_POLICY, McpAuthPolicy, McpAuthPolicyContext
  mcp.auth.assert.ts        assertMcpAuth
  mcp.request.context.ts    McpContextBase, McpRequestContext, McpToolContext,
                            McpResourceContext, McpPromptContext, mcpContext (ALS),
                            createMcpRequestContext
  mcp.elicitation.ts        McpElicit, McpElicitFormParams, McpElicitOptions,
                            MCP_DEFAULT_ELICITATION_TIMEOUT_MS, mcpElicitationSupport
  mcp.authentication.session.ts
                            requireMcpAuthenticationSession, McpAuthenticatedContext
  mcp.require.policy.ts     requireMcpPolicy, RequireMcpPolicyOptions
  mcp.tool.handler.ts       McpToolHandler, McpToolHandlerMap
  mcp.help.tool.handler.ts  McpHelpToolHandler, McpHelpToolOptions, help tool defaults
  mcp.resource.handler.ts   McpResourceHandler, McpResourceHandlerMap
  mcp.prompt.handler.ts     McpPromptHandler, McpPromptHandlerMap
  mcp.ui.ts                 MCP Apps constants and types, withMcpUi, mcpUiSupport,
                            getMcpUiCapability, getMcpUiToolMeta, isMcpUiAppOnlyTool
  mcp.ui.resource.handler.ts
                            McpUiResource, McpUiResourceOptions
  mcp.server.factory.ts     McpServerFactory — memoized lists, stable handlers
  mcp.transport.ts          KoaMcpTransport — single-exchange, stateless only
  mcp.session.registry.ts   McpSessionRegistry, McpStatefulExchange
  mcp.dispatcher.ts         McpDispatcher
```

Tests are in `tests/`, mirroring `src/`.

Invariants a change must not break:

- **No dependency on `@maroonedsoftware/koa` or `@maroonedsoftware/fastify`.** The
  transport-neutral `McpRequestContext` exists to keep it that way, as did the structural
  `McpAuthPolicyContext` before it was deprecated. `KoaMcpTransport` is named for its use case, not
  for an import. `McpAuthenticationHandler` reaches both adapters through `authentication`, which is
  a layer below either.
- Request-scoped state flows through `AsyncLocalStorage`, never through closures captured per
  request. This is the concurrency-safety invariant.
- A new request-scoped value is declared on `McpContextBase` and spread into the derived contexts
  by `createMcpRequestContext`. Do not add a field to `McpToolContext` or `McpResourceContext`
  directly unless it is genuinely per-invocation, like `toolName`, `uri`, and `signal`.
- `tools/list`, `resources/list` and `prompts/list` stay memoized at factory construction; the handler maps are
  bootstrap-frozen.
- Bearer comparison stays constant-time, with the length guard that covers an empty or mismatched
  token without tripping `timingSafeEqual`.
- Adding stateful mode was additive and must stay that way — the stateless path shares the same
  factory, handler maps, request context, and auth.
- `@maroonedsoftware/cache` stays an optional peer; nothing in `src/` may import it unconditionally.

User-visible changes need a changeset in `.changeset/`.
