import crypto from 'node:crypto';
import { Injectable } from 'injectkit';
import { RateLimiterCompatibleAbstract } from 'rate-limiter-flexible';
import { httpError, unauthorizedError } from '@maroonedsoftware/errors';
import { PolicyService } from '@maroonedsoftware/policies';
import { AuditRecorder } from '../../audit/audit.recorder.js';
import type { PasswordCredentialAction, PasswordVerifyFailureReason } from '../../audit/password.audit.event.js';
import { PasswordFactorRepository, PasswordValue } from './password.factor.repository.js';
import { PasswordStrengthProvider } from '../../providers/password.strength.provider.js';
import { PasswordHashProvider } from '../../providers/password.hash.provider.js';
import { CacheProvider } from '@maroonedsoftware/cache';
import { DateTime, Duration } from 'luxon';
import { AuthenticationSessionService } from '../../authentication.session.service.js';

type RegistrationPayload = {
  id: string;
  hash: string;
  salt: string;
  expiresAt: number;
  issuedAt: number;
};

/** What happens to the actor's sessions when their password is changed or removed. */
export type PasswordCredentialChangeOptions = {
  /**
   * The session to leave signed in, normally the one making the request. Every
   * other session of the actor is revoked.
   */
  keepSessionToken?: string;
  /**
   * Set `false` to leave every session alive, for a caller that revokes them
   * itself or changes a password for a reason that does not call for it.
   * Defaults to `true`.
   */
  revokeSessions?: boolean;
};

/**
 * Service for managing password-based authentication factors.
 *
 * Hashing and verification are delegated to {@link PasswordHashProvider} (the
 * bundled default is `Argon2idPasswordHashProvider`). Acceptability rules
 * (strength + reuse prevention) live in the
 * `password.allowed` policy, resolved via the injected {@link PolicyService};
 * register a subclass of `PasswordAllowedPolicy` to override either rule.
 * Verification is rate-limited via the injected
 * {@link RateLimiterCompatibleAbstract}.
 *
 * Two creation flows are supported:
 * - Direct: {@link createPasswordFactor} — checks the `password.allowed` policy and persists in one call.
 * - Two-step registration: {@link registerPasswordFactor} stages a hashed payload
 *   in the cache and returns a `registrationId`; {@link createPasswordFactorFromRegistration}
 *   binds it to an actor. This lets callers collect a password before the actor
 *   record exists (e.g. during a sign-up flow that also verifies an email).
 *
 * Changing or removing a password revokes the actor's sessions when an
 * {@link AuthenticationSessionService} is bound, so whoever signed in with the
 * old one is signed out. Pass `keepSessionToken` to keep the caller's own.
 */
@Injectable()
export class PasswordFactorService {
  constructor(
    private readonly passwordFactorRepository: PasswordFactorRepository,
    private readonly rateLimiter: RateLimiterCompatibleAbstract,
    private readonly passwordStrengthProvider: PasswordStrengthProvider,
    private readonly passwordHashProvider: PasswordHashProvider,
    private readonly policyService: PolicyService,
    private readonly cache: CacheProvider,
    /** Records verification outcomes and credential changes. Defaulted, so audit is opt-in. */
    private readonly audit: AuditRecorder = new AuditRecorder(),
    /**
     * Used to revoke the actor's sessions when their password is changed or
     * removed. Optional so the service can still be constructed standalone; bind
     * it in DI (as any app using sessions already does) and it happens by default.
     */
    private readonly authenticationSessionService?: AuthenticationSessionService,
  ) {}

  /** Revoke the actor's sessions after a credential change, unless the caller opted out. */
  private async revokeSessions(actorId: string, action: PasswordCredentialAction, options: PasswordCredentialChangeOptions) {
    if (options.revokeSessions === false) return;
    if (!this.authenticationSessionService) {
      await this.audit.record({
        type: 'password.sessions_not_revoked',
        category: 'privilege',
        outcome: 'success',
        actorId,
        data: { action },
      });
      return;
    }
    const count = await this.authenticationSessionService.revokeAllForSubject(
      actorId,
      'credential_change',
      options.keepSessionToken === undefined ? {} : { exceptSessionToken: options.keepSessionToken },
    );
    await this.audit.record({ type: 'password.sessions_revoked', category: 'privilege', outcome: 'success', actorId, data: { action, count } });
  }

  /** Record a refused password. Emitted at the decision point, never from a catch block. */
  private async auditVerifyFailed(actorId: string, reason: PasswordVerifyFailureReason, factorId?: string) {
    await this.audit.record({
      type: 'password.verify.failed',
      category: 'login',
      outcome: 'failure',
      actorId,
      data: { reason, ...(factorId === undefined ? {} : { factorId }) },
    });
  }

  /** The one answer for every refusal that must not reveal why. */
  private invalidCredentials(message: string) {
    return unauthorizedError('Bearer error="invalid_credentials"').withInternalDetails({ message });
  }

  private getRegistrationKey(key: string) {
    return `password_factor_registration_${key}`;
  }

  private async lookupRegistration(registrationId: string) {
    const response = await this.cache.get(this.getRegistrationKey(registrationId));
    return response ? (JSON.parse(response) as RegistrationPayload) : undefined;
  }

  private async lookupRegistrationByValue(value: string) {
    const registrationId = await this.cache.get(this.getRegistrationKey(value));
    return registrationId ? await this.lookupRegistration(registrationId) : undefined;
  }

  private async ensurePasswordAllowed(password: string, previousPasswords?: ReadonlyArray<PasswordValue>) {
    const result = await this.policyService.check('auth.factor.password.allowed', { password, previousPasswords });
    if (result.allowed) {
      return;
    }
    if (result.reason === 'weak_password') {
      throw httpError(400).withDetails({ password: result.details?.warning, suggestions: result.details?.suggestions });
    }
    if (result.reason === 'reused_password') {
      throw httpError(400).withDetails({ password: 'Password is the same as a previous one' });
    }
    throw httpError(400)
      .withDetails({ password: result.reason })
      .withInternalDetails(result.details ?? {});
  }

  private async cacheRegistration(value: string, payload: RegistrationPayload, expiration: Duration) {
    const registrationId = payload.id ?? crypto.randomBytes(32).toString('base64url');

    payload.id = registrationId;

    await this.cache.set(this.getRegistrationKey(registrationId), JSON.stringify(payload), expiration);
    await this.cache.set(this.getRegistrationKey(value), registrationId, expiration);
    return registrationId;
  }

  /**
   * Stage a password registration without yet binding it to an actor.
   *
   * Validates strength, hashes the password, and caches the salted hash under a
   * fresh `registrationId` for 10 minutes. The caller completes registration by
   * calling {@link createPasswordFactorFromRegistration} with that id once the
   * actor record exists.
   *
   * Idempotent in two ways:
   * - If `registrationId` is supplied and resolves to a cached registration,
   *   that registration is returned. Useful for retrying without churning the
   *   id (e.g. when stitching this flow into a longer onboarding state machine).
   * - Otherwise, if a pending registration is already cached for the same
   *   password (matched by hash + salt), the existing `registrationId` is
   *   returned. Useful for retrying a sign-up without re-staging the same secret.
   *
   * In both cases `alreadyRegistered` is set to `true`.
   *
   * @param password       - The plaintext password to stage.
   * @param registrationId - Optional caller-supplied id. When set, the method
   *   first checks for a cached registration under this id before falling back
   *   to the password-keyed lookup; on a cache miss it is also used as the id
   *   of the freshly cached registration.
   * @returns `{ registrationId, expiresAt, issuedAt, alreadyRegistered }` —
   *   the registration reference, when it expires, when it was originally
   *   issued (both as Luxon `DateTime`s), and whether this call hit a
   *   previously-cached registration.
   * @throws HTTP 400 when the password fails the configured strength policy.
   */
  async registerPasswordFactor(password: string, registrationId?: string) {
    await this.ensurePasswordAllowed(password);

    const { hash, salt } = await this.passwordHashProvider.hash(password);
    const existingRegistration = registrationId
      ? await this.lookupRegistration(registrationId)
      : await this.lookupRegistrationByValue(`${hash}:${salt}`);
    if (existingRegistration) {
      return {
        registrationId: existingRegistration.id,
        expiresAt: DateTime.fromSeconds(existingRegistration.expiresAt),
        issuedAt: DateTime.fromSeconds(existingRegistration.issuedAt),
        alreadyRegistered: true,
      };
    }

    const payload = {
      id: registrationId,
      hash,
      salt,
      expiresAt: DateTime.utc()
        .plus(Duration.fromDurationLike({ minutes: 10 }))
        .toUnixInteger(),
      issuedAt: DateTime.utc().toUnixInteger(),
    } as RegistrationPayload;

    registrationId = await this.cacheRegistration(`${hash}:${salt}`, payload, Duration.fromDurationLike({ minutes: 10 }));
    return {
      registrationId,
      expiresAt: DateTime.fromSeconds(payload.expiresAt),
      issuedAt: DateTime.fromSeconds(payload.issuedAt),
      alreadyRegistered: false,
    };
  }

  /**
   * Complete a staged registration by attaching the cached password hash to an actor.
   *
   * On success the cached registration entries (under both the registration id
   * and the password hash) are deleted so the registration cannot be replayed.
   * The persisted factor is created with `needsReset = false`.
   *
   * Unlike {@link createPasswordFactor}, this method does not re-check strength
   * (already validated at staging time) and does not check for an existing
   * factor on the actor — callers that need that guarantee should enforce it
   * themselves before invoking this method.
   *
   * @param actorId        - The actor to attach the factor to.
   * @param registrationId - The registration reference returned by {@link registerPasswordFactor}.
   * @returns The newly persisted {@link PasswordFactor}.
   * @throws HTTP 404 when the registration has expired or does not exist.
   */
  async createPasswordFactorFromRegistration(actorId: string, registrationId: string) {
    const raw = await this.cache.take(this.getRegistrationKey(registrationId));
    if (!raw) {
      throw httpError(404).withDetails({ registrationId: 'not found' });
    }
    const registration = JSON.parse(raw) as RegistrationPayload;
    await this.cache.delete(this.getRegistrationKey(`${registration.hash}:${registration.salt}`));

    const factor = await this.passwordFactorRepository.createFactor(actorId, { hash: registration.hash, salt: registration.salt, needsReset: false });

    return factor;
  }

  /**
   * Check whether a registration is still pending (i.e. cached and not yet expired).
   *
   * @param registrationId - The registration reference returned by {@link registerPasswordFactor}.
   * @returns `true` if the registration exists and has not expired, `false` otherwise.
   */
  async hasPendingRegistration(registrationId: string) {
    return (await this.lookupRegistration(registrationId)) !== undefined;
  }

  /**
   * Creates a new password factor after validating strength. Throws 409 if the actor already has one.
   *
   * @returns The newly persisted {@link PasswordFactor}.
   */
  async createPasswordFactor(actorId: string, password: string, needsReset: boolean = false) {
    await this.ensurePasswordAllowed(password);

    const existingFactor = await this.passwordFactorRepository.getFactor(actorId, actorId);
    if (existingFactor) {
      throw httpError(409).withDetails({ actorId: 'Password factor already exists' });
    }

    const value = await this.passwordHashProvider.hash(password);
    const factor = await this.passwordFactorRepository.createFactor(actorId, { ...value, needsReset });
    await this.audit.record({
      type: 'password.created',
      category: 'credential',
      outcome: 'success',
      actorId,
      data: { factorId: factor.id, needsReset },
    });

    return factor;
  }

  /**
   * Replaces the actor's password after validating strength and checking the last 10 passwords for reuse.
   * Revokes the actor's sessions; see {@link PasswordCredentialChangeOptions}.
   *
   * @returns The updated {@link PasswordFactor}.
   */
  async updatePasswordFactor(actorId: string, password: string, needsReset: boolean = false, options: PasswordCredentialChangeOptions = {}) {
    let factor = await this.passwordFactorRepository.getFactor(actorId, actorId);
    if (!factor) {
      throw httpError(404).withDetails({ actorId: 'Password factor not found' });
    }

    const previousPasswords = await this.passwordFactorRepository.listPreviousPasswords(actorId, 10);
    await this.ensurePasswordAllowed(password, previousPasswords);

    factor = await this.passwordFactorRepository.updateFactor(actorId, { ...(await this.passwordHashProvider.hash(password)), needsReset });
    await this.audit.record({
      type: 'password.updated',
      category: 'credential',
      outcome: 'success',
      actorId,
      data: { factorId: factor.id, needsReset },
    });
    await this.revokeSessions(actorId, 'update', options);

    return factor;
  }

  /** Permanently removes the actor's password factor. Revokes the actor's sessions; see {@link PasswordCredentialChangeOptions}. */
  async deleteFactor(actorId: string, options: PasswordCredentialChangeOptions = {}) {
    await this.passwordFactorRepository.deleteFactor(actorId, actorId);
    await this.audit.record({ type: 'password.deleted', category: 'credential', outcome: 'success', actorId, data: {} });
    await this.revokeSessions(actorId, 'delete', options);
  }

  /**
   * Verifies the actor's password against the stored hash, enforcing rate limiting.
   *
   * A caller who does not know the password learns nothing about the account: a
   * missing factor, a deactivated one, and a wrong password all answer the same
   * `invalid_credentials`, and a missing factor still costs one hash so the
   * response time does not tell them apart. `reset_password` is answered only
   * once the password has been proven. The audit event keeps the real reason.
   *
   * @returns The verified {@link PasswordFactor} on success.
   * @throws HTTP 429 when rate-limited.
   * @throws HTTP 401 (`Bearer error="invalid_credentials"`) when the factor is missing
   *   or inactive, or the password is wrong.
   * @throws HTTP 401 (`Bearer error="reset_password"`) when the password is right but
   *   the factor is flagged `needsReset`.
   */
  async verifyPassword(actorId: string, password: string) {
    try {
      await this.rateLimiter.consume(actorId);
    } catch (error) {
      // Its own event, not a `verify.failed` reason: a wrong password is one
      // person mistyping, a burst of these is the lockout signal, and collapsing
      // them would hide that burst in the counts.
      await this.audit.record({ type: 'password.verify.rate_limited', category: 'login', outcome: 'failure', actorId, data: {} });
      throw httpError(429)
        .withInternalDetails({ message: `password authentication has been rate limited for actor: ${actorId}` })
        .withCause(error as Error);
    }

    const passwordFactor = await this.passwordFactorRepository.getFactor(actorId, actorId);

    if (!passwordFactor) {
      // Spend what a verification costs, so a missing factor is not the fast answer.
      await this.passwordHashProvider.hash(password);
      await this.auditVerifyFailed(actorId, 'no_active_factor');
      throw this.invalidCredentials(`${actorId} missing active password factor`);
    }

    const matches = await this.passwordHashProvider.verify(password, passwordFactor.value.hash, passwordFactor.value.salt);

    if (!passwordFactor.active) {
      await this.auditVerifyFailed(actorId, 'no_active_factor');
      throw this.invalidCredentials(`${actorId} missing active password factor`);
    }

    if (!matches) {
      await this.auditVerifyFailed(actorId, 'invalid_password', passwordFactor.id);
      throw this.invalidCredentials(`${actorId} invalid password attempt`);
    }

    if (passwordFactor.needsReset) {
      await this.auditVerifyFailed(actorId, 'reset_required', passwordFactor.id);
      throw unauthorizedError('Bearer error="reset_password"').withInternalDetails({ message: `${actorId} needs to reset password` });
    }

    await this.rateLimiter.reward(actorId);
    await this.audit.record({
      type: 'password.verify.succeeded',
      category: 'login',
      outcome: 'success',
      actorId,
      data: { factorId: passwordFactor.id },
    });

    return passwordFactor;
  }

  /**
   * Changes the actor's password and clears the `needsReset` flag. Validates strength before persisting.
   * Revokes the actor's sessions; see {@link PasswordCredentialChangeOptions}.
   *
   * @returns The updated {@link PasswordFactor}.
   */
  async changePassword(actorId: string, password: string, options: PasswordCredentialChangeOptions = {}) {
    await this.ensurePasswordAllowed(password);

    const passwordFactor = await this.passwordFactorRepository.getFactor(actorId, actorId);
    if (!passwordFactor) {
      throw httpError(404).withDetails({ actorId: 'Password factor not found' });
    }

    const value = await this.passwordHashProvider.hash(password);
    const updatedFactor = await this.passwordFactorRepository.updateFactor(actorId, { ...value, needsReset: false });
    // The recovery path's credential change: RecoveryOrchestrator calls this to
    // complete a reset, so it is what an auditor looks for after a recovery.
    await this.audit.record({
      type: 'password.changed',
      category: 'credential',
      outcome: 'success',
      actorId,
      data: { factorId: updatedFactor.id },
    });
    await this.revokeSessions(actorId, 'change', options);

    return updatedFactor;
  }

  /**
   * Evaluate the strength of a password without throwing.
   *
   * Pass-through to the injected {@link PasswordStrengthProvider} for callers
   * that want to surface live strength feedback (e.g. a sign-up form meter)
   * without taking a separate dependency on the provider.
   *
   * @param password   - The password to evaluate.
   * @param userInputs - Additional strings or numbers to penalise if found in the
   *   password (e.g. the user's name, email, or date of birth).
   * @returns `{ valid, score, feedback }` — `valid` is `true` when `score >= 3`.
   */
  async checkPasswordStrength(password: string, ...userInputs: (string | number)[]) {
    return this.passwordStrengthProvider.checkStrength(password, ...userInputs);
  }

  /**
   * Assert that a password meets the configured strength threshold, throwing on failure.
   *
   * Pass-through to the injected {@link PasswordStrengthProvider}.
   *
   * @param password   - The password to evaluate.
   * @param userInputs - Additional context values to penalise (see {@link checkPasswordStrength}).
   * @throws HTTP 400 with `{ password: warning, suggestions: [...] }` details when the score is below threshold.
   */
  async ensurePasswordStrength(password: string, ...userInputs: (string | number)[]) {
    await this.passwordStrengthProvider.ensureStrength(password, ...userInputs);
  }

  /**
   * Clear the rate limiter counter for an actor.
   *
   * Useful after an out-of-band recovery (e.g. successful magic-link sign-in
   * or admin unlock) so the next password attempt isn't blocked by 429s
   * accumulated from the failed attempts that triggered the recovery.
   */
  async clearRateLimit(actorId: string) {
    await this.rateLimiter.delete(actorId);
    // A privilege change, not bookkeeping: it lifts a lockout. "Who unlocked
    // this account" is a question about this event.
    await this.audit.record({ type: 'password.rate_limit_cleared', category: 'privilege', outcome: 'success', actorId, data: {} });
  }

  /**
   * Retrieve the password factor for an actor.
   *
   * Password factors are one-per-actor, so the factor id and actor id coincide
   * — this helper hides that and looks the factor up by actor id alone.
   */
  async getFactor(actorId: string) {
    return await this.passwordFactorRepository.getFactor(actorId, actorId);
  }
}
