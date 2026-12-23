import { invalidAuthenticationSession } from '@maroonedsoftware/authentication';
import type { McpConfig } from './mcp.config.js';
import type { McpContextBase } from './mcp.request.context.js';

/** Reads one request header, case-insensitively. An absent header is `undefined` or `''`. */
export type McpHeaderAccessor = (name: string) => string | undefined;

/** The part of {@link McpConfig} that decides which requests are checked, and against what. */
type McpOriginConfig = Pick<McpConfig, 'allowedHosts' | 'allowedOrigins' | 'allowUnauthenticated' | 'bearerToken'>;

/** Splits a `Host` value into its hostname (an IPv6 literal keeps its brackets) and any port. */
const HOST = /^(\[[^\]]*\]|[^:]*)(?::\d+)?$/;

/** The lowercase hostname of a `Host` value, or `undefined` when it is not one. */
const hostnameOf = (host: string): string | undefined => HOST.exec(host.toLowerCase())?.[1];

/** Whether a hostname always means this machine, so no DNS answer can point it here from elsewhere. */
const isLoopback = (hostname: string | undefined): boolean =>
  hostname !== undefined &&
  (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname));

/** Whether an `Origin` value is a page served from this machine. */
const isLoopbackOrigin = (origin: string): boolean => {
  const match = /^https?:\/\/(.+)$/i.exec(origin);
  return match?.[1] !== undefined && isLoopback(hostnameOf(match[1]));
};

/** An entry with a port must match exactly; one without matches the hostname on any port. */
const hostAllowed = (host: string, allowed: readonly string[]): boolean => {
  const wanted = host.toLowerCase();
  const hostname = hostnameOf(wanted);
  return hostname !== undefined && allowed.some(entry => entry.toLowerCase() === wanted || entry.toLowerCase() === hostname);
};

const originAllowed = (origin: string, allowed: readonly string[]): boolean =>
  allowed.some(entry => entry.toLowerCase().replace(/\/$/, '') === origin.toLowerCase());

/** Whether anybody authenticated this request. A web page cannot attach another site's credential. */
const isAuthenticated = (context: McpContextBase): boolean =>
  context.auth !== undefined || (context.authenticationSession !== undefined && context.authenticationSession !== invalidAuthenticationSession);

/** Whether the endpoint is serving this request with no authentication, as {@link McpConfig.allowUnauthenticated} permits. */
const isOpen = (config: McpOriginConfig, context: McpContextBase): boolean =>
  config.allowUnauthenticated === true && config.bearerToken === undefined && !isAuthenticated(context);

/**
 * How the request's `Host` and `Origin` need checking: `'configured'` when the config lists
 * what is allowed, `'default'` when only the loopback rule for an open endpoint applies, and
 * `undefined` when nothing does.
 */
export const mcpOriginCheck = (config: McpOriginConfig, context: McpContextBase): 'configured' | 'default' | undefined => {
  if (config.allowedHosts !== undefined || config.allowedOrigins !== undefined) return 'configured';
  return isOpen(config, context) ? 'default' : undefined;
};

/**
 * Checks a request's `Host` and `Origin` against {@link McpConfig.allowedHosts} and
 * {@link McpConfig.allowedOrigins}. For an open endpoint a list that is not set defaults to
 * loopback, so a web page cannot reach a developer's MCP server, by DNS rebinding or directly.
 *
 * A request with no `Origin` passes that half: only browsers send one.
 *
 * @returns Which header is refused, or `undefined` when the request may go ahead.
 */
export const refusedMcpHeader = (config: McpOriginConfig, context: McpContextBase, getHeader: McpHeaderAccessor): 'Host' | 'Origin' | undefined => {
  const open = isOpen(config, context);

  const host = getHeader('host') ?? '';
  if (config.allowedHosts !== undefined ? !hostAllowed(host, config.allowedHosts) : open && !isLoopback(hostnameOf(host))) return 'Host';

  const origin = getHeader('origin') ?? '';
  if (origin === '') return undefined;
  if (config.allowedOrigins !== undefined ? !originAllowed(origin, config.allowedOrigins) : open && !isLoopbackOrigin(origin)) return 'Origin';

  return undefined;
};
