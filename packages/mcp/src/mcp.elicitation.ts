import type { ElicitRequestFormParams, ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpContextBase } from './mcp.request.context.js';

/**
 * How long {@link McpElicit} waits for the person's answer when the caller does
 * not say (5 minutes). A person reading a question is slower than any handler,
 * so this is deliberately far longer than {@link import('./mcp.config.js').MCP_DEFAULT_REQUEST_TIMEOUT_MS}.
 */
export const MCP_DEFAULT_ELICITATION_TIMEOUT_MS = 300_000;

/** What a form elicitation asks: the text the person reads, and the fields (if any) they fill in. */
export type McpElicitFormParams = Pick<ElicitRequestFormParams, 'message' | 'requestedSchema'>;

/** Per-call options for {@link McpElicit}. */
export interface McpElicitOptions {
  /** Milliseconds to wait for the answer. Defaults to {@link MCP_DEFAULT_ELICITATION_TIMEOUT_MS}. */
  timeoutMs?: number;
}

/**
 * Asks the person, through their client, mid tool call (MCP `elicitation/create`,
 * form mode). Resolves with the client's answer: `action` is `'accept'` (with
 * `content` holding the filled-in fields), `'decline'` or `'cancel'`. Rejects when
 * the client does not answer within the timeout or the call is cancelled.
 *
 * The request travels on the tool call's own response stream, so it needs a
 * transport that can carry a server-to-client request inside a response: a
 * stateful session. See {@link McpToolContext.elicit} for when it is present.
 */
export type McpElicit = (params: McpElicitFormParams, options?: McpElicitOptions) => Promise<ElicitResult>;

/**
 * Whether the client on this request can be asked a question mid call:
 *
 * - `'supported'`: it declared the `elicitation` capability with form mode (an
 *   empty `elicitation: {}` means form, as the spec keeps it for older clients).
 * - `'unsupported'`: it sent capabilities without that, or declared URL mode only.
 * - `'unknown'`: no capabilities are known, which is always the case in
 *   stateless mode, where no `initialize` reached the request's server and no
 *   question could be carried anyway.
 */
export type McpElicitationSupport = 'supported' | 'unsupported' | 'unknown';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Classifies the client on this request; see {@link McpElicitationSupport}. A
 * handler that needs to ask reads {@link McpToolContext.elicit} directly, which is
 * present exactly when this answers `'supported'`; this is for telling an
 * unknown client from one that said no, to word a refusal.
 */
export const mcpElicitationSupport = (context: McpContextBase): McpElicitationSupport => {
  if (context.clientCapabilities === undefined) return 'unknown';
  const elicitation = context.clientCapabilities.elicitation;
  if (!isRecord(elicitation)) return 'unsupported';
  return 'form' in elicitation || !('url' in elicitation) ? 'supported' : 'unsupported';
};
