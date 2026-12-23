/* eslint-disable @typescript-eslint/no-unsafe-declaration-merging */
import type { Implementation } from '@modelcontextprotocol/sdk/types.js';
import { Injectable } from 'injectkit';

/**
 * Session strategy for the MCP HTTP transport.
 *
 * - `'stateless'` — each POST is a self-contained JSON-RPC request/response. No
 *   session state, no affinity, trivially horizontally scalable. Cannot push
 *   server-initiated messages (progress, notifications, sampling). **Default.**
 * - `'stateful'` — a `Server` + Streamable-HTTP transport is kept alive per
 *   `Mcp-Session-Id` and reused across the session's requests, enabling SSE
 *   streaming and server→client messages at the cost of session affinity and
 *   eviction. See {@link import('./mcp.session.registry.js').McpSessionRegistry}.
 */
export type McpSessionMode = 'stateless' | 'stateful';

/**
 * Default per-request handler timeout (30s), applied when
 * {@link McpConfig.requestTimeoutMs} is unset. See that field for what the
 * timeout does and does not do.
 */
export const MCP_DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Default idle time (30 minutes) after which a stateful session is closed, applied
 * when {@link McpConfig.sessionIdleTimeoutMs} is unset.
 */
export const MCP_DEFAULT_SESSION_IDLE_TIMEOUT_MS = 1_800_000;

/**
 * Default number of stateful sessions held at once, applied when
 * {@link McpConfig.maxSessions} is unset.
 */
export const MCP_DEFAULT_MAX_SESSIONS = 1_000;

/**
 * Configuration for the MCP package. Declared as an abstract `@Injectable()`
 * class so it doubles as a DI token (mirrors the `Logger` pattern in
 * `@maroonedsoftware/logger` and `DiscordConfig` in `@maroonedsoftware/discord`).
 *
 * Consumers register a concrete value at bootstrap, typically resolved from
 * `AppConfig`:
 *
 * ```ts
 * const mcpConfig = appConfig.getAs<McpConfig>('mcp');
 * registry.register(McpConfig).useValue(mcpConfig);
 * ```
 *
 * Services in this package take `McpConfig` directly in their constructor.
 */
export interface McpConfig {
  /** Server name advertised to clients during `initialize` (MCP `serverInfo.name`). */
  serverName: string;
  /** Server version advertised to clients during `initialize` (MCP `serverInfo.version`). */
  version: string;
  /**
   * Icons advertised as `serverInfo.icons` during `initialize`, for a client to show
   * beside the server. Prefer an `https` URL to a `data:` URI. Omitted from
   * `initialize` when unset.
   */
  icons?: Implementation['icons'];
  /** Where to read about the server, advertised as `serverInfo.websiteUrl`. Omitted from `initialize` when unset. */
  websiteUrl?: string;
  /**
   * Guidance for the model, returned as `instructions` in the `initialize` result.
   * Clients that honour it (Claude among them) put it in the model's context as
   * soon as the server is attached, so it is the place to say what the server is
   * for and how its tools fit together.
   *
   * It is a hint, not a contract: a client may ignore or truncate it. Keep it short,
   * and scope any "when the user asks about X" guidance, since it is in context for
   * every conversation the server is attached to, related or not. Omitted from
   * `initialize` when unset.
   */
  instructions?: string;
  /**
   * Session strategy for the HTTP transport. Defaults to `'stateless'` when
   * omitted — see {@link McpSessionMode}.
   */
  sessionMode?: McpSessionMode;
  /**
   * Shared bearer token accepted by the bundled {@link import('./mcp.auth.policy.js').McpAuthPolicy}.
   *
   * This is a **scaffold-grade** auth seam: a single static token compared in
   * constant time. Production MCP servers act as OAuth 2.0 resource servers and
   * validate a JWT access token against an authorization server — swap
   * {@link import('./mcp.auth.js').verifyMcpBearer} (or subclass the policy) for
   * that when you wire real auth. Leave unset to run the endpoint unauthenticated
   * (development only).
   */
  bearerToken?: string;
  /**
   * Run the endpoint with **no authentication**, deliberately.
   *
   * Required to boot without a {@link bearerToken}: the bundled
   * {@link import('./mcp.auth.policy.js').McpAuthPolicy} throws rather than
   * quietly serving every caller, so an endpoint is never open by omission. Set
   * this only for local development, and grep for it in production config the
   * way you would any other kill switch.
   *
   * Ignored when a `bearerToken` is set: the token is enforced, since the more
   * restrictive of two contradictory settings is the safe one to honour.
   */
  allowUnauthenticated?: boolean;
  /**
   * `AuthenticationSession.subject` assigned to a caller who presents the
   * {@link bearerToken}, by
   * {@link import('./mcp.authentication.handler.js').McpAuthenticationHandler}.
   * Defaults to {@link import('./mcp.authentication.handler.js').MCP_DEFAULT_SUBJECT}.
   *
   * Worth setting: policies and permission tuples key on `subject`, so this is the
   * name the MCP client goes by everywhere authorization is decided. One shared
   * token means one subject — it identifies the client, not a user.
   */
  subject?: string;
  /**
   * Per-request timeout (in milliseconds) after which the `signal` on a
   * tool/resource handler context aborts. Defaults to
   * {@link MCP_DEFAULT_REQUEST_TIMEOUT_MS} (30s).
   *
   * Cancellation is **cooperative**: the timeout aborts the signal, it does not
   * abandon the handler's promise. A handler that forwards `context.signal` to
   * its async work stops; one that ignores it runs to completion.
   */
  requestTimeoutMs?: number;
  /**
   * Stateful mode only: milliseconds a session may go without a request before
   * the registry closes it. Defaults to {@link MCP_DEFAULT_SESSION_IDLE_TIMEOUT_MS}
   * (30 minutes). A session with a request in flight is never closed. A client
   * whose session was closed is answered 404 and starts a new one with
   * `initialize`, as the protocol has it.
   */
  sessionIdleTimeoutMs?: number;
  /**
   * Stateful mode only: how many sessions may be open at once. Defaults to
   * {@link MCP_DEFAULT_MAX_SESSIONS} (1,000).
   *
   * At the limit, a new session replaces the longest-idle session of whichever
   * subject holds the most, so one caller opening sessions in a loop closes its own
   * and not other people's. A client whose session was closed starts a new one after
   * the 404, as for an idle one. When no session can be closed, because those are all
   * in use, the `initialize` is answered 503.
   */
  maxSessions?: number;
  /**
   * `Host` values the endpoint answers to. An entry with a port (`'localhost:3000'`)
   * must match exactly; one without matches the hostname on any port. Anything else
   * is answered 403, and an empty list allows nothing.
   *
   * When unset, any host is accepted, except on an endpoint serving a request with
   * no authentication (see {@link McpConfig.allowUnauthenticated}): that one answers
   * only to `localhost`, `*.localhost`, `127.0.0.0/8` and `[::1]`. A web page could
   * otherwise reach it by DNS rebinding. List the name here to serve such an
   * endpoint under another one, e.g. between containers.
   *
   * Behind a proxy this is compared with the `Host` the app receives.
   *
   * Stateless routes must pass `getHeader` to
   * {@link import('./mcp.dispatcher.js').McpDispatcher.dispatch} for this to be checked.
   */
  allowedHosts?: string[];
  /**
   * `Origin` values accepted from browsers, e.g. `'https://app.example.com'`. Any
   * other is answered 403. A request with no `Origin` is not from a browser page and
   * is accepted. An empty list refuses every browser page.
   *
   * When unset, any origin is accepted, except on an endpoint serving a request with
   * no authentication, which accepts only pages served from this machine. Checked
   * under the same conditions as {@link McpConfig.allowedHosts}.
   */
  allowedOrigins?: string[];
}

@Injectable()
export abstract class McpConfig implements McpConfig {}
