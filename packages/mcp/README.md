# @maroonedsoftware/mcp

Transport-agnostic [Model Context Protocol](https://modelcontextprotocol.io) **server** support for ServerKit. It wraps the official [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) so it fits ServerKit's patterns instead of owning your stack:

- tools and resources are DI-registered `@Injectable()` handler maps (like the Discord/Slack dispatchers), not imperative `server.tool()` calls;
- the SDK's low-level `Server` stays the protocol engine (JSON-RPC framing, capability negotiation, `initialize`), while registration and transport are ServerKit-native seams;
- request context (request id, logger, auth subject, authentication session) is threaded to handlers via `AsyncLocalStorage`, so one set of handlers serves concurrent requests safely.

The package owns no HTTP routes — wire `McpDispatcher` from your own Koa (or Express/Fastify/Lambda) handler. It targets MCP over **Streamable HTTP**; stdio transport is out of scope.

## Installation

```bash
pnpm add @maroonedsoftware/mcp @modelcontextprotocol/sdk
```

## Exports

| Symbol                                                    | Purpose                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `McpConfig`                                               | Abstract `@Injectable()` token; carries `serverName`, `version`, optional `icons`, `websiteUrl`, `instructions`, `sessionMode`, `bearerToken`, `allowUnauthenticated`, `subject`, `requestTimeoutMs`, `sessionIdleTimeoutMs`, `maxSessions`, `allowedHosts`, `allowedOrigins`. Consumer registers a concrete value. |
| `McpAuthenticationHandler`                                | `AuthenticationHandler` resolving the shared token into an `AuthenticationSession`. Register under the `bearer` scheme — the supported way to authenticate MCP.                                                                                                                                                     |
| `MCP_DEFAULT_SUBJECT`                                     | `'mcp'` — the `session.subject` assigned when `McpConfig.subject` is unset.                                                                                                                                                                                                                                         |
| `compareMcpToken(provided, expected)`                     | Constant-time token comparison with a length guard. A blank side is `false`.                                                                                                                                                                                                                                        |
| `McpDispatcher`                                           | Entry point. `dispatch(message, context, options?)` for stateless mode; `dispatchStateful(exchange, context, options?)` for stateful. Selects the mode from `McpConfig.sessionMode`.                                                                                                                                |
| `McpInstructions` / `McpDispatchOptions`                  | Per-dispatch `instructions` override: fixed text or a function of the caller, resolved for `initialize` only.                                                                                                                                                                                                       |
| `McpServerFactory`                                        | Builds SDK `Server` instances wired to the handler maps — memoizes the `tools/list` payload and uses stable, ALS-backed request handlers.                                                                                                                                                                           |
| `McpToolHandler` / `McpToolHandlerMap`                    | One-method tool handler interface (`handle(args, context)`) + its `Map<toolName, handler>` DI token.                                                                                                                                                                                                                |
| `ExplainedToolHandler` / `explainToolErrors(map)`         | Wraps a tool (or every tool in a map) so a thrown `HttpError` becomes an `isError` result the model can act on, instead of a JSON-RPC error.                                                                                                                                                                        |
| `CappedToolHandler` / `capToolResults(map, { maxChars })` | Wraps a tool (or every tool in a map) so a result whose text runs past `maxChars` is cut and ends with a hint telling the model to ask for less.                                                                                                                                                                    |
| `closestMcpNames(wanted, names)`                          | The registered names nearest a guessed tool name. A call to an unregistered tool answers with them as an `isError` result instead of a JSON-RPC error.                                                                                                                                                              |
| `McpHelpToolHandler`                                      | Opt-in `help` tool: an overview plus every other tool's description, for clients that ignore `instructions` and for text that must be current per call.                                                                                                                                                             |
| `McpResourceHandler` / `McpResourceHandlerMap`            | Resource handler interface (`read(uri, context)`) + its `Map<uri, handler>` DI token.                                                                                                                                                                                                                               |
| `McpUiResource`                                           | Base class for an MCP Apps `ui://` resource: subclass it, return the app HTML from `html(context)`, and it is served with the MCP Apps MIME type and `_meta.ui`.                                                                                                                                                    |
| `withMcpUi(tool, ui)`                                     | Returns a tool definition with `_meta.ui` (`resourceUri`, `visibility`) merged in.                                                                                                                                                                                                                                  |
| `mcpUiSupport(context)` / `getMcpUiCapability`            | Whether this request's client renders MCP Apps (`'supported'`, `'unsupported'`, or `'unknown'` in stateless mode), and the capability it advertised.                                                                                                                                                                |
| `context.elicit` / `mcpElicitationSupport(context)`       | Ask the person a question mid tool call (MCP form elicitation), present only in a stateful session whose client declared it; and whether this request's client can be asked (`'supported'`, `'unsupported'`, or `'unknown'` in stateless mode).                                                                     |
| `MCP_UI_EXTENSION` / `MCP_UI_MIME_TYPE`                   | `'io.modelcontextprotocol/ui'` and `'text/html;profile=mcp-app'`.                                                                                                                                                                                                                                                   |
| `McpPromptHandler` / `McpPromptHandlerMap`                | Prompt handler interface (`get(args, context)`) + its `Map<name, handler>` DI token. Register the map even when empty.                                                                                                                                                                                              |
| `McpSessionRegistry`                                      | Stateful-mode registry: one SDK `Server` + `StreamableHTTPServerTransport` per `Mcp-Session-Id`, reused across the session.                                                                                                                                                                                         |
| `KoaMcpTransport`                                         | Minimal single-exchange `Transport` for stateless mode (one JSON-RPC message in, one response out).                                                                                                                                                                                                                 |
| `McpRequestContext` / `createMcpRequestContext`           | Request-scoped context threaded to handlers (request id, logger, auth info, authentication session, request-scoped container), plus the factory that builds one from your `ctx`.                                                                                                                                    |
| `verifyMcpBearer(input)`                                  | Pure bearer-token verifier. Returns `McpAuthInfo` or throws `McpError`. **Scaffold-grade** — swap for OAuth resource-server JWT validation.                                                                                                                                                                         |
| `isBlankBearerToken(bearerToken)`                         | Distinguishes an unset shared token from one configured as a blank string. Both fail closed; only the second is a misconfiguration.                                                                                                                                                                                 |
| `assertMcpAuth(container, getHeader)`                     | Gates a request on `MCP_AUTH_POLICY` and returns the identity it resolved, for `context.auth`. Throws 401 on denial.                                                                                                                                                                                                |
| `McpAuthPolicy`                                           | `@maroonedsoftware/policies` form of `verifyMcpBearer` (registered under `MCP_AUTH_POLICY`). Slots into koa's `requireSignature`.                                                                                                                                                                                   |
| `requireMcpAuthenticationSession(context)`                | Narrows a handler context to an authenticated `AuthenticationSession`, or throws 401. Use it before evaluating a policy in a tool.                                                                                                                                                                                  |
| `McpError` / `IsMcpError`                                 | `ServerkitError` subclass for non-HTTP domain failures, plus its type guard.                                                                                                                                                                                                                                        |

## Configuration

The package does not read `AppConfig` itself — services take `McpConfig` directly via DI. Resolve it at bootstrap and register it:

```ts
import { AppConfigBuilder, AppConfigSourceJson } from '@maroonedsoftware/appconfig';
import { McpConfig } from '@maroonedsoftware/mcp';

const appConfig = await new AppConfigBuilder().addSource(new AppConfigSourceJson('./config.json')).build();

const mcpConfig = appConfig.getAs<McpConfig>('mcp');
registry.register(McpConfig).useValue(mcpConfig);
```

```jsonc
// config.json
{
  "mcp": {
    "serverName": "my-service",
    "version": "1.0.0",
    "instructions": "Answers questions about my-service. Start with search_docs.", // optional
    "sessionMode": "stateless", // optional; "stateless" (default) or "stateful"
    "bearerToken": "${env:MCP_BEARER_TOKEN}", // enables the bundled auth policy
    // "allowUnauthenticated": true,          // only in place of bearerToken, only in development
    "requestTimeoutMs": 30000, // optional
    "sessionIdleTimeoutMs": 1800000, // optional; stateful only
    "maxSessions": 1000, // optional; stateful only
    "allowedHosts": ["mcp.example.com"], // optional
    "allowedOrigins": ["https://app.example.com"], // optional
  },
}
```

| Field                  | Required | Used by                                                                                                                                                                        |
| ---------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `serverName`           | yes      | Advertised to clients as `serverInfo.name` during `initialize`.                                                                                                                |
| `version`              | yes      | Advertised as `serverInfo.version`.                                                                                                                                            |
| `icons`                | no       | Advertised as `serverInfo.icons`, for a client to show beside the server. Prefer an `https` URL to a `data:` URI.                                                              |
| `websiteUrl`           | no       | Advertised as `serverInfo.websiteUrl`.                                                                                                                                         |
| `instructions`         | no       | Guidance for the model, sent as `instructions` in the `initialize` result. Clients that honour it put it in context whenever the server is attached; keep it short and scoped. |
| `sessionMode`          | no       | `'stateless'` (default) or `'stateful'` — see [session modes](#session-modes).                                                                                                 |
| `bearerToken`          | no       | Shared token accepted by `McpAuthPolicy`. Unset requires `allowUnauthenticated`.                                                                                               |
| `allowUnauthenticated` | no       | Run with no authentication, deliberately. Required when `bearerToken` is unset; ignored when it is set. Development only.                                                      |
| `subject`              | no       | `session.subject` for a caller presenting the token. Defaults to `MCP_DEFAULT_SUBJECT` (`'mcp'`). Policies and permission tuples key on it.                                    |
| `requestTimeoutMs`     | no       | Milliseconds after which `context.signal` aborts. Defaults to `MCP_DEFAULT_REQUEST_TIMEOUT_MS` (30s). Cooperative: forward the signal or the handler runs on.                  |
| `sessionIdleTimeoutMs` | no       | Stateful only. A session with no request for this long is closed. Defaults to `MCP_DEFAULT_SESSION_IDLE_TIMEOUT_MS` (30 minutes).                                              |
| `maxSessions`          | no       | Stateful only. Sessions open at once. Defaults to `MCP_DEFAULT_MAX_SESSIONS` (1,000). See [session modes](#session-modes).                                                     |
| `allowedHosts`         | no       | `Host` values the endpoint answers to. See [Host and Origin checks](#host-and-origin-checks).                                                                                  |
| `allowedOrigins`       | no       | `Origin` values accepted from browsers. See [Host and Origin checks](#host-and-origin-checks).                                                                                 |

## Instructions

`McpConfig.instructions` is sent to clients in the `initialize` result. Clients that honour it put it in the model's context whenever the server is attached, so use it to say what the server is for and how its tools fit together. Keep it short, and scope it ("when the user asks about payroll…"), since it is in context for unrelated conversations too.

To vary it per endpoint or per caller, pass `instructions` to the dispatcher. It is fixed text or a function of the request, and it runs only for `initialize`:

```ts
const instructions = async (context: McpContextBase) => {
  const roles = await context.container?.get(RoleService).rolesFor(context.authenticationSession?.subject);
  return roles?.includes('admin') ? ADMIN_WELCOME : undefined; // undefined falls back to McpConfig.instructions
};

const response = await dispatcher.dispatch(ctx.parsedBody as JSONRPCMessage, context, { instructions, getHeader: name => ctx.get(name) });
```

For clients that ignore `instructions`, or text that must reflect the caller on every call rather than once per session, add the opt-in help tool. The model calls it when the user asks what it can do:

```ts
registry
  .register(McpToolHandlerMap)
  .useFactory(container => {
    const tools = new McpToolHandlerMap([['search_docs', container.get(SearchDocsTool)]]);
    tools.set('help', new McpHelpToolHandler({ tools, overview: instructions }));
    return tools;
  })
  .asSingleton();
```

Instructions steer the model; they grant nothing. Tools still enforce their own permissions, and the text is computed once per MCP session, so a role change mid-session is not reflected. Per-user text also needs a per-user identity: behind the shared-token `McpAuthenticationHandler` every caller has the same subject.

## Defining tools

A tool is an `@Injectable()` handler exposing its advertisement (`definition`) and a `handle(args, context)` method. Validate `args` against `definition.inputSchema` before use.

```ts
import { Injectable } from 'injectkit';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { McpToolHandler, McpToolHandlerMap, type McpToolContext } from '@maroonedsoftware/mcp';

@Injectable()
class SearchDocsTool implements McpToolHandler {
  readonly definition = {
    name: 'search_docs',
    description: 'Full-text search across the docs.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  } as const;

  async handle(args: Record<string, unknown>, context: McpToolContext): Promise<CallToolResult> {
    context.logger.info('search_docs', { requestId: context.requestId });
    const hits = await search(String(args.query));
    return { content: [{ type: 'text', text: hits.join('\n') }] };
  }
}

// Bootstrap
registry.register(SearchDocsTool).useClass(SearchDocsTool).asSingleton();

registry.register(McpToolHandlerMap).useMap(McpToolHandlerMap).set('search_docs', SearchDocsTool);
registry.register(McpResourceHandlerMap).useMap(McpResourceHandlerMap); // empty is fine
registry.register(McpPromptHandlerMap).useMap(McpPromptHandlerMap); // empty is fine, but required
```

Resources follow the same shape with `McpResourceHandler` (`read(uri, context)`), registered by URI in `McpResourceHandlerMap`. The dispatcher advertises only the capabilities backed by a non-empty map, so a tools-only server doesn't claim resource support.

Prompts follow it too: an `McpPromptHandler` exposes a `definition` (name, description, `arguments`) and `get(args, context)`, which returns the messages the client inserts. Register them by name in `McpPromptHandlerMap`. Unlike tools, prompts are picked by the user (clients show them as slash commands or menu entries), which makes one a good home for a guided "get started" flow:

```ts
@Injectable()
class WelcomePrompt implements McpPromptHandler {
  readonly definition = { name: 'welcome', description: 'Get started with my-service.' };

  async get(_args: Record<string, string>, _context: McpPromptContext) {
    return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text: 'Show me what you can do here.' } }] };
  }
}

registry.register(McpPromptHandlerMap).useMap(McpPromptHandlerMap).set('welcome', WelcomePrompt);
```

### Explaining failures to the model

A tool that throws surfaces as a JSON-RPC error, which the model cannot do much with. Wrap your tools with `explainToolErrors` and a thrown `HttpError` becomes a tool result with `isError: true` and text the model can act on:

| Status        | What the model is told                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 400, 422      | Each invalid or missing field by path (a `body.` / `query.` prefix is dropped), then "ask the user for these, then call again". |
| 401, 403      | "This caller is not allowed to do that", plus the scope an `insufficient_scope` `WWW-Authenticate` challenge names.             |
| 404, 409      | The error's message.                                                                                                            |
| anything else | A generic failure. The internal message and details are never relayed; the error is logged on `context.logger`.                 |

Anything that is not an `HttpError` is rethrown unchanged. Apply it where you build the map:

```ts
import { McpToolHandlerMap, explainToolErrors } from '@maroonedsoftware/mcp';

registry
  .register(McpToolHandlerMap)
  .useFactory(container => explainToolErrors(new McpToolHandlerMap([['search_docs', container.get(SearchDocsTool)]])))
  .asSingleton();
```

`new ExplainedToolHandler(handler)` wraps a single tool.

### Capping result size

A tool that returns a huge result fills the model's context, and the model answers from whatever it reads. Wrap your tools with `capToolResults` and a result whose text runs past `maxChars` (summed over its text blocks) is cut and ends with a hint on how to get less:

```text
… [cut at 20000 of 184213 characters: ask for less: a narrower search or filter, a smaller limit, or the next page]
```

The text block the cap falls in is cut, later text blocks are dropped, and non-text blocks are kept. A cut result drops `structuredContent`, since it is usually the same data and would send the whole payload anyway. A tool that declares an `outputSchema` must return `structuredContent` unless the result is an error, so its cut result is marked `isError: true`. A result within the cap is returned unchanged.

```ts
import { McpToolHandlerMap, capToolResults, explainToolErrors } from '@maroonedsoftware/mcp';

registry
  .register(McpToolHandlerMap)
  .useFactory(container =>
    capToolResults(explainToolErrors(new McpToolHandlerMap([['search_docs', container.get(SearchDocsTool)]])), { maxChars: 20_000 }),
  )
  .asSingleton();
```

`new CappedToolHandler(handler, { maxChars })` wraps a single tool.

### Unknown tool names

A call naming a tool that is not registered does not end in a JSON-RPC error. It returns a tool result with `isError: true` that names the tool and up to three of the closest registered names, nearest first, so the model can retry with a real one:

```text
No tool named "list_channel". The closest: list_channels, read_channel. Call one of those instead.
```

A name counts as close when it shares an underscore-separated word with the guess or is a few edits from it. Only tools this client was listed are suggested, so an app-only tool never reaches a client without MCP UI. `closestMcpNames(wanted, names)` is exported for the same matching elsewhere.

## MCP UI (MCP Apps)

[MCP Apps](https://github.com/modelcontextprotocol/ext-apps) lets a tool point at a `ui://` HTML resource that the host renders in a sandboxed iframe next to the conversation. Two pieces make one: a resource that serves the app, and a tool whose definition names it.

```ts
import { Injectable } from 'injectkit';
import { McpUiResource, mcpUiSupport, withMcpUi, type McpToolContext, type McpToolHandler } from '@maroonedsoftware/mcp';

@Injectable()
class MetricChartApp extends McpUiResource {
  constructor() {
    super({ uri: 'ui://charts/metric', name: 'metric_chart', ui: { csp: { connectDomains: ['https://api.example.com'] } } });
  }

  protected async html(): Promise<string> {
    return chartAppHtml; // a bundled single-file app
  }
}

@Injectable()
class ShowMetricTool implements McpToolHandler {
  readonly definition = withMcpUi(
    { name: 'show_metric', description: 'Chart a metric over time.', inputSchema: { type: 'object', properties: { metric: { type: 'string' } } } },
    { resourceUri: 'ui://charts/metric' },
  );

  async handle(args: Record<string, unknown>, context: McpToolContext) {
    const series = await loadSeries(String(args.metric));
    const summary = `${series.name}: ${series.latest} (${series.change} over 30 days)`;
    // Always return text the model can read. Add the app's data when the client can render it.
    if (mcpUiSupport(context) === 'unsupported') return { content: [{ type: 'text' as const, text: summary }] };
    return { content: [{ type: 'text' as const, text: summary }], structuredContent: { series } };
  }
}

registry.register(McpResourceHandlerMap).useMap(McpResourceHandlerMap).set('ui://charts/metric', MetricChartApp);
```

A tool with `visibility: ['app']` is callable only from the rendered app (a refresh button, say), never by the model.

What the server does for you:

- Advertises the `io.modelcontextprotocol/ui` extension in `initialize` when any tool or resource carries UI.
- In a stateful session, a client that did not negotiate the extension gets a `tools/list` with app-only tools left out and `_meta.ui` stripped, and a `resources/list` without the `ui://` apps.
- In stateless mode the client's capabilities are never seen (each request gets a fresh `Server`), so `mcpUiSupport` returns `'unknown'` and the listings are sent in full. A UI host needs app-only tools listed to enforce their visibility.

## Asking the person (elicitation)

A tool can stop and ask the person, through their client, before it acts: a confirmation before something destructive, or a value the model should not choose. `context.elicit` sends an MCP `elicitation/create` (form mode) on the tool call's own response stream and resolves with the client's answer.

```ts
import { mcpElicitationSupport, type McpToolContext } from '@maroonedsoftware/mcp';

async handle(args: Record<string, unknown>, context: McpToolContext) {
  if (!context.elicit) {
    const why = mcpElicitationSupport(context) === 'unknown' ? 'this server cannot ask' : 'this client cannot ask';
    return { isError: true, content: [{ type: 'text' as const, text: `Refused: deleting needs the person's yes, and ${why}.` }] };
  }
  const answer = await context.elicit({ message: `Delete ${args.name}?`, requestedSchema: { type: 'object', properties: {} } });
  if (answer.action !== 'accept') return { isError: true, content: [{ type: 'text' as const, text: 'The person declined.' }] };
  // ...act
}
```

- `context.elicit` is present only in a **stateful** session whose client declared `elicitation` (an empty `{}` or `{ form: {} }`) in `initialize`. A stateless request can carry no server-to-client message, so it is always absent there; a handler that must ask refuses when it is missing.
- `action` is `'accept'` (with `content` holding the fields), `'decline'` or `'cancel'`. `content` is not checked against `requestedSchema`; validate it before use.
- It waits `timeoutMs` (default `MCP_DEFAULT_ELICITATION_TIMEOUT_MS`, 5 minutes) and then rejects. The wait does not count against `requestTimeoutMs`: the timeout behind `context.signal` pauses while the person reads.
- `dispatchStateful` does not settle until the tool call has answered, question included, so a route that wraps the dispatch in a request transaction holds it for as long as the person takes. Keep `timeoutMs` short where that matters.

## Serving MCP

You own the route. Add `bodyParserMiddleware(['application/json'])` first (ServerKit puts the parsed payload on `ctx.parsedBody`, never on koa's `ctx.request.body`), gate it with `requirePolicy({ policy: false })`, build an `McpRequestContext` from `ctx`, and dispatch. The mode is chosen from `McpConfig.sessionMode`. On Fastify the same context values come from `request.requestId`, `request.logger`, `request.authenticationSession`, and `request.container`, accepted content types go in the route's `config.body`, and the guard goes in `preHandler`.

Authentication has already happened by the time the route runs: the authentication stack resolved the `Authorization` header into `ctx.authenticationSession`. `{ policy: false }` rejects an unauthenticated caller with 401 without applying the MFA policy, which a shared-token session cannot satisfy. See [Authentication](#authentication).

```ts
import { bodyParserMiddleware, requirePolicy } from '@maroonedsoftware/koa';
import { McpDispatcher, createMcpRequestContext } from '@maroonedsoftware/mcp';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

router.post('/mcp', bodyParserMiddleware(['application/json']), requirePolicy({ policy: false }), async ctx => {
  const dispatcher = ctx.container.get(McpDispatcher);
  const context = createMcpRequestContext({
    requestId: ctx.requestId,
    logger: ctx.logger,
    authenticationSession: ctx.authenticationSession,
    container: ctx.container,
  });

  if (dispatcher.sessionMode === 'stateful') {
    ctx.respond = false; // hand the raw response stream to the SDK transport (SSE)
    await dispatcher.dispatchStateful(
      { req: ctx.req, res: ctx.res, body: ctx.parsedBody, sessionId: ctx.get('mcp-session-id') || undefined },
      context,
    );
    return;
  }

  const response = await dispatcher.dispatch(ctx.parsedBody as JSONRPCMessage, context, { getHeader: name => ctx.get(name) });
  if (response) ctx.body = response;
  else ctx.status = 202; // a notification — nothing to return
});
```

## Session modes

`McpConfig.sessionMode` selects the transport strategy over one shared core (the same handler maps, factory, auth, and request context back both):

|                                                             | `'stateless'` (default)                                    | `'stateful'`                                                             |
| ----------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------ |
| Per request                                                 | fresh `Server` via `KoaMcpTransport`, one JSON response    | reuses a `Server` + `StreamableHTTPServerTransport` per `Mcp-Session-Id` |
| `initialize`                                                | independent per request                                    | once per session                                                         |
| Server→client push (progress, notifications, sampling, SSE) | not available                                              | available                                                                |
| Scaling                                                     | trivial — no session affinity, any node serves any request | requires session affinity (sticky routing or externalized session state) |

In stateful mode a session belongs to the authentication subject that opened it: the same `Mcp-Session-Id` under any other subject is answered `404 Session not found`, exactly as an unknown or closed session is, and that 404 is what tells a client to send a fresh `initialize`. A session idle past `sessionIdleTimeoutMs` is closed on the registry's next request, unless it has a request in flight. Sessions live in memory, so a restart ends them all; spec-following clients recover through the same 404.

At `maxSessions` a new session replaces the longest-idle session of whichever subject holds the most, so a caller opening sessions in a loop closes its own rather than other people's. If the sessions it could replace are all in use, the `initialize` is answered 503. An open SSE stream counts as in use, so set `maxSessions` above the number of clients you expect to be connected at once.

Start stateless; it covers request/response tool servers and scales horizontally. Switch to stateful when you need streaming or server-initiated messages. For multi-node stateful deployments, front `McpSessionRegistry` with sticky routing or externalize session/event state (the SDK's `eventStore`, which you implement, for example over [`@maroonedsoftware/cache`](../cache)).

## Host and Origin checks

A web page can send requests to a server on the visitor's own machine, directly or by DNS rebinding, so MCP requires servers to check where a request came from. `allowedHosts` and `allowedOrigins` list what to accept; anything else is answered 403. A host entry without a port matches any port. A request with no `Origin` is not from a browser page and passes that check.

When a list is unset nothing is checked, with one exception: a request served with **no authentication** (`allowUnauthenticated`) must use a loopback host (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`) and, if it has an `Origin`, a loopback one. To run such an endpoint under another name, for example between containers, list the name in `allowedHosts`.

`dispatchStateful` reads the headers from the request. `dispatch` sees only the message, so pass it `getHeader`, as in the route above. Without it, a configured list throws, and the loopback default logs a warning and is not enforced.

## Authentication

`McpAuthenticationHandler` resolves the shared bearer token into an `AuthenticationSession`, so an MCP caller is authenticated by the same stack as every other route and arrives at a tool as an ordinary session.

Register it under the `bearer` scheme. Most servers already have a JWT handler there, and a scheme holds exactly one handler, so chain them with `ChainedAuthenticationHandler`:

```ts
import {
  AuthenticationHandlerChain,
  AuthenticationHandlerMap,
  AuthenticationSchemeHandler,
  ChainedAuthenticationHandler,
  JwtAuthenticationHandler,
} from '@maroonedsoftware/authentication';
import { McpAuthenticationHandler } from '@maroonedsoftware/mcp';

registry.register(McpAuthenticationHandler).useClass(McpAuthenticationHandler).asSingleton();
registry.register(JwtAuthenticationHandler).useClass(JwtAuthenticationHandler).asSingleton();

registry.register(AuthenticationHandlerChain).useArray(AuthenticationHandlerChain).push(McpAuthenticationHandler).push(JwtAuthenticationHandler);

registry.register(ChainedAuthenticationHandler).useClass(ChainedAuthenticationHandler).asSingleton();
registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('bearer', ChainedAuthenticationHandler);
registry.register(AuthenticationSchemeHandler).useClass(AuthenticationSchemeHandler);
```

Chain order affects only how much work a request does. Handlers decline by returning `invalidAuthenticationSession`, so a JWT-bearing request that reaches `McpAuthenticationHandler` first simply falls through.

**Why a handler and not a header check.** `authenticationPlugin` (Fastify) and `authenticationMiddleware` (Koa) read `Authorization`, hand it to `AuthenticationSchemeHandler`, and then **delete it from the request** so it cannot be captured by logging. That happens on every route, before any of them run. Anything re-reading the header afterwards sees nothing — which is why the older `assertMcpAuth` / `requireSignature` path is deprecated: on a server with the standard stack it denied every request.

The session it mints is honest about being a shared secret. `subject` is `McpConfig.subject` (default `'mcp'`), identifying the client rather than a user. `factors` is empty, because no authentication factor method describes a static token — so mount `/mcp` with `requirePolicy({ policy: false })`, since the default MFA gate would reject it. `sessionToken` is a fresh random value per request, never the bearer token, so the credential cannot leak through anything that logs a session. `claims.mcp` is `true`, so a policy override can recognise the session.

The endpoint is never open by omission. The handler throws unless the config says something definite: a `bearerToken` to enforce, or `allowUnauthenticated: true` to run with none. A missing key and a blank string both fail closed, since neither shows that anyone chose to run unauthenticated. Setting both enforces the token, the more restrictive of the two. Running unauthenticated the handler resolves nobody — presenting a token to an endpoint that has none configured proves nothing — so the route must also be mounted without a session guard in that mode.

The check runs on the first MCP request rather than at boot, because the package has no module lifecycle to hook. A misconfigured server starts and answers 500.

> **This is a scaffold-grade seam.** A production MCP server acts as an OAuth 2.0 resource server and validates a JWT access token's signature, `aud`, `exp`, and scopes against an authorization server. Write another `AuthenticationHandler` that does so and put it in the chain; nothing downstream of `authenticationSession` changes.

### Deprecated: the header-reading path

`McpAuthPolicy`, `MCP_AUTH_POLICY`, `assertMcpAuth`, `verifyMcpBearer`, `McpAuthInfo`, `McpAuthOptions`, `MCP_AUTHORIZATION_HEADER`, and `context.auth` express the same check as a `@maroonedsoftware/policies` policy read off the `Authorization` header, driven by Koa's `requireSignature` or by `assertMcpAuth`. They still work on a server with no authentication stack, and they are removed in a later major.

Prefer `McpAuthenticationHandler`: it works behind the standard stack, and it collapses two identity models (`context.auth` and `context.authenticationSession`) into one.

### Per-tool enforcement

The guard on `POST /mcp` gates the mount, not the individual tools. Once a caller clears it, every registered tool is callable — including tools generated from operations whose HTTP routes carry a stricter policy. A tool that needs its own rule enforces it in `handle`, using the session the route put on the context:

```ts
import { PolicyService } from '@maroonedsoftware/policies';
import { requireMcpPolicy, type McpToolContext } from '@maroonedsoftware/mcp';

@Injectable()
class RefundPaymentTool implements McpToolHandler {
  readonly definition = {/* … */} as const;

  constructor(
    private readonly payments: PaymentsService,
    private readonly policies: PolicyService,
  ) {}

  async handle(args: Record<string, unknown>, context: McpToolContext) {
    const session = await requireMcpPolicy(context, this.policies, { policy: 'payments.write' });

    const { paymentId } = await parseAndValidate(args, RefundArgs);
    return { content: [{ type: 'text' as const, text: await this.payments.refund(paymentId) }] };
  }
}
```

`requireMcpPolicy` narrows the session (401 if there is none) and asserts the policy against it (403 on deny), returning the session. Omitting `policy` requires only a valid session, which is the default — unlike the HTTP `requirePolicy()`, whose default is `MFA_SATISFIED_POLICY`. A caller authenticated by `McpAuthenticationHandler` holds a shared token and so carries no factors, and the MFA gate would reject every request. Pass `MFA_SATISFIED_POLICY` explicitly on a server whose MCP callers hold real user sessions.

Relationship-based checks compose the same way. Inject the `AuthorizationModel` and `PermissionsTupleRepository` from [`@maroonedsoftware/permissions`](../permissions), take the object id from the tool's own `args`, and use `session.subject` as the subject — ideally inside a policy, so the HTTP route and the tool evaluate one rule rather than two copies of it.

> This needs a route that resolves an identity. The bundled `McpAuthPolicy` checks a shared token and identifies nobody, so behind it `context.authenticationSession` is unset and every check above fails closed. Run the real authentication stack (a JWT scheme handler, for instance) on the MCP route when you want per-tool enforcement.

Note that an error thrown from a handler — the 401 above, or `assert`'s 403 — is returned as a JSON-RPC error inside a 200 response. The status code and `WWW-Authenticate` header do not reach the client.

## Limitations

- Streamable HTTP only. stdio transport is out of scope.
- The bundled auth is a static shared token; wire real OAuth resource-server validation before production.
- Stateful mode assumes single-process session storage unless you externalize it (see [session modes](#session-modes)).
- Elicitation needs stateful mode. `context.elicit` is always absent on a stateless request.
- MCP UI support detection needs stateful mode. Stateless requests report `'unknown'` and get unfiltered listings.

## License

MIT — see [LICENSE](./LICENSE).
