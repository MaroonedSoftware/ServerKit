import crypto from 'node:crypto';

/**
 * Hash a caller-supplied setup binding for storage. Only the digest is cached,
 * so a binding derived from a session (a session digest, say) never sits in
 * the cache in a form that could be presented back.
 *
 * @internal Shared by the authenticator and FIDO factor services.
 */
export const hashSetupBinding = (binding: string) => crypto.createHash('sha256').update(binding, 'utf8').digest('base64url');

/**
 * Whether `binding` matches the stored `bindingHash`, compared in constant time.
 * `false` when either side is absent: an unbound setup matches no binding and a
 * bound one matches only its own.
 *
 * @internal Shared by the authenticator and FIDO factor services.
 */
export const matchesSetupBinding = (bindingHash: string | undefined, binding: string | undefined) => {
  if (bindingHash === undefined || binding === undefined) {
    return false;
  }
  const expected = Buffer.from(bindingHash);
  const actual = Buffer.from(hashSetupBinding(binding));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
};

/**
 * Whether an open setup may be handed back to the caller that asked for it,
 * rather than superseded by a fresh one.
 *
 * - With a `binding`, only a setup stored with the same binding is resumed.
 * - Without one, only a setup the caller named by its own `registrationId` and
 *   that was stored without a binding is resumed. An id-less, unbound call
 *   never resumes, because the actor pointer it would resume through is shared
 *   by every session of the account.
 *
 * @internal Shared by the authenticator and FIDO factor services.
 */
export const canResumeSetup = (bindingHash: string | undefined, binding: string | undefined, namedById: boolean) => {
  if (binding !== undefined) {
    return matchesSetupBinding(bindingHash, binding);
  }
  return namedById && bindingHash === undefined;
};

/**
 * Whether a completion may proceed against a setup stored with `bindingHash`.
 * A setup stored without one (an unbound setup, or one cached by a release
 * that had no bindings) completes as before; a bound one requires its binding.
 *
 * @internal Shared by the authenticator and FIDO factor services.
 */
export const canCompleteSetup = (bindingHash: string | undefined, binding: string | undefined) =>
  bindingHash === undefined || matchesSetupBinding(bindingHash, binding);
