import { Injectable } from 'injectkit';
import { httpError } from '@maroonedsoftware/errors';
import { Logger } from '@maroonedsoftware/logger';
import { isInitializeRequest, isJSONRPCRequest, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { McpConfig, McpSessionMode } from './mcp.config.js';
import { McpError } from './mcp.error.js';
import { mcpOriginCheck, refusedMcpHeader } from './mcp.request.origin.js';
import { McpServerFactory } from './mcp.server.factory.js';
import { McpSessionRegistry, type McpStatefulExchange } from './mcp.session.registry.js';
import { KoaMcpTransport } from './mcp.transport.js';
import { mcpContext, type McpRequestContext } from './mcp.request.context.js';
import { resolveMcpInstructions, type McpDispatchOptions } from './mcp.instructions.js';

/**
 * Single entry point for serving MCP over ServerKit's Koa transport. Selects the
 * session strategy from {@link McpConfig.sessionMode} (default `'stateless'`) but
 * shares one core — the same {@link McpServerFactory}, handler maps, request
 * context, and auth — across both modes. Adding stateful is additive; it does not
 * change the stateless path.
 *
 * Transport-agnostic in the ServerKit sense: the consumer's route receives the
 * request, gates it with the auth policy, builds an {@link McpRequestContext},
 * and calls {@link McpDispatcher.dispatch} (stateless) or
 * {@link McpDispatcher.dispatchStateful} (stateful).
 *
 * @example Koa route (mode selected by config)
 * ```ts
 * // `bodyParserMiddleware` is what populates `ctx.parsedBody` and `ctx.rawBody`; koa's own
 * // `ctx.request.body` is never set by ServerKit.
 * router.post('/mcp', bodyParserMiddleware(['application/json']), async (ctx) => {
 *   const auth = await assertMcpAuth(ctx.container, name => ctx.get(name));
 *   const dispatcher = ctx.container.get(McpDispatcher);
 *   const context = createMcpRequestContext({ requestId: ctx.requestId, logger: ctx.logger, authenticationSession: ctx.authenticationSession, container: ctx.container, auth });
 *
 *   if (dispatcher.sessionMode === 'stateful') {
 *     ctx.respond = false; // hand the raw response stream to the SDK transport (SSE)
 *     await dispatcher.dispatchStateful({ req: ctx.req, res: ctx.res, body: ctx.parsedBody, sessionId: ctx.get('mcp-session-id') }, context);
 *     return;
 *   }
 *
 *   const response = await dispatcher.dispatch(ctx.parsedBody as JSONRPCMessage, context, { getHeader: name => ctx.get(name) });
 *   if (response) ctx.body = response;
 *   else ctx.status = 202; // a notification — nothing to return
 * });
 * ```
 */
@Injectable()
export class McpDispatcher {
  private warnedUnchecked = false;

  constructor(
    private readonly factory: McpServerFactory,
    private readonly sessions: McpSessionRegistry,
    private readonly config: McpConfig,
    private readonly logger: Logger,
  ) {}

  /** Resolved session strategy — `'stateless'` unless the config opts into `'stateful'`. */
  get sessionMode(): McpSessionMode {
    return this.config.sessionMode ?? 'stateless';
  }

  /**
   * Stateless dispatch: run one JSON-RPC message through an ephemeral `Server`
   * and return its response. Returns `undefined` for a notification (no `id`,
   * nothing to serialize) — the caller acks with an empty 202.
   *
   * The {@link McpRequestContext} is made ambient via {@link mcpContext} for the
   * duration of the call so the factory's stable handlers resolve it.
   *
   * `options.instructions` is resolved only for an `initialize` message, the one
   * response that carries it, so a resolver costs nothing on any other call.
   *
   * @throws {HttpError} 403 when `Host` or `Origin` is not allowed. See
   *   {@link McpConfig.allowedHosts} and {@link McpConfig.allowedOrigins}.
   * @throws {@link McpError} when either list is configured and `options.getHeader`
   *   was not passed, since the check the config asks for cannot be made.
   */
  async dispatch(message: JSONRPCMessage, context: McpRequestContext, options: McpDispatchOptions = {}): Promise<JSONRPCMessage | undefined> {
    this.assertOrigin(context, options);

    const expectsResponse = isJSONRPCRequest(message);
    const instructions = isInitializeRequest(message) ? await resolveMcpInstructions(options.instructions, context) : undefined;

    return mcpContext.run(context, async () => {
      const server = this.factory.create(instructions);
      const transport = new KoaMcpTransport();
      await server.connect(transport);

      const responsePromise = transport.response();
      transport.receive(message);

      const response = expectsResponse ? await responsePromise : undefined;
      await server.close();
      return response;
    });
  }

  /**
   * Stateful dispatch: delegate to {@link McpSessionRegistry}, which reuses (or
   * opens) a session keyed by `Mcp-Session-Id` and writes the response — SSE
   * included — directly to `exchange.res`. Only valid when
   * {@link McpDispatcher.sessionMode} is `'stateful'`. `options.instructions`
   * is resolved when the request opens a session.
   */
  async dispatchStateful(exchange: McpStatefulExchange, context: McpRequestContext, options: McpDispatchOptions = {}): Promise<void> {
    if (this.sessionMode !== 'stateful') {
      this.logger.warn('dispatchStateful called while sessionMode is not "stateful"; check your route wiring');
    }
    await this.sessions.handle(exchange, context, options);
  }

  /** Refuses a stateless request whose `Host` or `Origin` is not allowed. */
  private assertOrigin(context: McpRequestContext, { getHeader }: McpDispatchOptions): void {
    const check = mcpOriginCheck(this.config, context);
    if (check === undefined) return;

    if (getHeader === undefined) {
      if (check === 'configured') {
        throw new McpError('McpConfig.allowedHosts or allowedOrigins is set; pass getHeader to dispatch so it can be checked').withInternalDetails({
          kind: 'misconfiguration',
          field: 'getHeader',
        });
      }
      // The loopback rule is a default nobody configured, so a route written before it keeps working.
      if (!this.warnedUnchecked) {
        this.warnedUnchecked = true;
        this.logger.warn('Unauthenticated MCP endpoint is reachable from web pages; pass getHeader to dispatch so Host and Origin are checked');
      }
      return;
    }

    const refused = refusedMcpHeader(this.config, context, getHeader);
    if (refused !== undefined) throw httpError(403).withInternalDetails({ reason: 'mcp_header_not_allowed', header: refused });
  }
}
