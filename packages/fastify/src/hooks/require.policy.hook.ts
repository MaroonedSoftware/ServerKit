import { invalidAuthenticationSession, MFA_SATISFIED_POLICY } from '@maroonedsoftware/authentication';
import { PolicyService } from '@maroonedsoftware/policies';
import { unauthorizedError } from '@maroonedsoftware/errors';
import type { onRequestAsyncHookHandler } from 'fastify';
import { policyGuards } from './policy.guards.js';

/**
 * Options for {@link requirePolicy}.
 */
export interface RequirePolicyOptions {
  /**
   * Policy name to evaluate against `{ session: request.authenticationSession }`
   * via {@link PolicyService.assert}. The policy is resolved from
   * `request.container` per request, so applications can swap the underlying rule
   * by registering their own policy class against the same name in
   * `PolicyRegistryMap`.
   *
   * Defaults to {@link MFA_SATISFIED_POLICY}. Pass `false` to validate the
   * session only (skip the policy check entirely).
   */
  policy?: string | false;
}

/**
 * Route guard that enforces a valid authentication session and, by
 * default, the {@link MFA_SATISFIED_POLICY} policy.
 *
 * Reads `request.authenticationSession` (set by `authenticationPlugin`) and:
 *
 * - Throws HTTP 401 with `WWW-Authenticate: Bearer error="invalid_token"`
 *   when the session is `invalidAuthenticationSession`.
 * - When `options.policy` is set (or omitted — the default is
 *   {@link MFA_SATISFIED_POLICY}), resolves the `PolicyService` from
 *   `request.container` and calls `assert(policy, { session })`. The policy
 *   declares its own wire-shape — including any `WWW-Authenticate` header
 *   needed for clients to drive re-auth — via `result.headers`.
 * - When `options.policy` is `false`, skips the policy check (the session
 *   only needs to be valid).
 * - Otherwise lets the request through.
 *
 * Put it in a route's `onRequest`, so a caller it refuses is answered before the body is read. It
 * works in `preHandler` too, but only after the whole body has been received, parsed, and validated;
 * `bodyParserPlugin` logs a warning at startup for a route that does that.
 *
 * @param options - Optional. Defaults to `{ policy: MFA_SATISFIED_POLICY }`.
 * @returns A Fastify hook handler to put in a route's `onRequest`.
 * @throws {HttpError} 401 when the session is invalid.
 * @throws {HttpError} 403 when the policy denies (with `details`, `headers`,
 *   and `internalDetails` populated by the policy).
 *
 * @example
 * ```typescript
 * // Default MFA gate
 * app.get('/profile', { onRequest: [requirePolicy()] }, handler);
 *
 * // AAL2 step-up gate
 * app.post('/admin/dangerous', { onRequest: [requirePolicy({ policy: 'auth.session.assurance.level' })] }, handler);
 *
 * // Authenticated-only (no policy)
 * app.post('/mfa/enroll', { onRequest: [requirePolicy({ policy: false })] }, handler);
 * ```
 */
export const requirePolicy = (options: RequirePolicyOptions = {}): onRequestAsyncHookHandler => {
  const policy = options.policy === undefined ? MFA_SATISFIED_POLICY : options.policy;

  const guard: onRequestAsyncHookHandler = async request => {
    const session = request.authenticationSession;

    if (session === invalidAuthenticationSession) {
      throw unauthorizedError('Bearer error="invalid_token"');
    }

    if (policy !== false) {
      const policyService = request.container.get(PolicyService);
      await policyService.assert(policy, { session });
    }
  };
  policyGuards.add(guard);
  return guard;
};
