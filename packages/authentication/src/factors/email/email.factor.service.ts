import crypto from 'node:crypto';
import { Injectable } from 'injectkit';
import { DateTime, Duration } from 'luxon';
import { OtpProvider } from '../../providers/otp.provider.js';
import { httpError, unauthorizedError } from '@maroonedsoftware/errors';
import { CacheProvider } from '@maroonedsoftware/cache';
import { AuditRecorder } from '../../audit/audit.recorder.js';
import { type AttemptLimit, checkGuess } from '../attempt.limiter.js';
import type { ChallengeFailureReason } from '../../audit/factor.audit.event.js';
import { EmailFactorRepository } from './email.factor.repository.js';
import { PolicyService } from '@maroonedsoftware/policies';
import { timingSafeCompare } from '../../helpers.js';

/** Default number of verification attempts allowed against a single challenge before it is invalidated. */
const DEFAULT_MAX_VERIFICATION_ATTEMPTS = 5;
/** Default number of wrong codes allowed per recipient within the window, across challenges. */
const DEFAULT_MAX_ATTEMPTS_PER_WINDOW = 20;
/** Default time a wrong code counts against its recipient. */
const DEFAULT_ATTEMPT_WINDOW = Duration.fromDurationLike({ hours: 1 });

type EmailPayload = {
  id: string;
  verificationMethod: 'code' | 'magiclink';
  secret?: string;
  code: string;
  expiresAt: number;
  issuedAt: number;
};

type IssuePayload = EmailPayload & {
  actorId: string;
  factorId: string;
};

type RegistrationPayload = EmailPayload & {
  value: string;
  /** Names this code's attempt counter. A re-used registration id gets a new one with its new code. */
  attemptId?: string;
};

/**
 * Configuration options for {@link EmailFactorService}.
 */
@Injectable()
export class EmailFactorServiceOptions {
  constructor(
    /** How long an OTP code-based registration or verification challenge remains valid. */
    public readonly otpExpiration: Duration = Duration.fromDurationLike({ minutes: 10 }),
    /** How long a magic link token remains valid. */
    public readonly magiclinkExpiration: Duration = Duration.fromDurationLike({ minutes: 30 }),
    /** Length of the generated OTP code, in digits. Defaults to 6. Ignored for the `magiclink` method. */
    public readonly tokenLength: number = 6,
    /** Maximum number of failed verification attempts allowed against a single challenge before it is invalidated. Defaults to 5. */
    public readonly maxVerificationAttempts: number = DEFAULT_MAX_VERIFICATION_ATTEMPTS,
    /**
     * Maximum number of wrong codes allowed for one factor, or one email address being registered, within
     * {@link attemptWindow}, however many codes are requested. Further codes are refused unchecked until
     * earlier attempts age out. Magic links do not count and are never refused by it. Defaults to 20.
     */
    public readonly maxAttemptsPerWindow: number = DEFAULT_MAX_ATTEMPTS_PER_WINDOW,
    /** How long a wrong code counts towards {@link maxAttemptsPerWindow}. Defaults to 1 hour. */
    public readonly attemptWindow: Duration = DEFAULT_ATTEMPT_WINDOW,
  ) {}
}

/**
 * Manages the lifecycle of email-based authentication factors, supporting both
 * OTP code and magic link verification flows.
 *
 * **Registration flow** (`code`):
 * 1. Call {@link registerEmailFactor} → receive a `registrationId` and a TOTP `code` to email to the user.
 * 2. Call {@link createEmailFactorFromRegistration} with the code the user submits → persists the factor.
 *
 * **Registration flow** (`magiclink`):
 * 1. Call {@link registerEmailFactor} → receive a `registrationId` and a one-time `code` token to embed in a link.
 * 2. Call {@link createEmailFactorFromRegistration} with the token from the link → persists the factor.
 *
 * **Verification flow** (signing in with an existing factor):
 * 1. Call {@link issueEmailChallenge} → receive a `verificationId` and a `code`/token to send.
 * 2. Call {@link verifyEmailChallenge} → returns the verified {@link EmailFactor} on success.
 */
@Injectable()
export class EmailFactorService {
  constructor(
    private readonly options: EmailFactorServiceOptions,
    private readonly emailFactorRepository: EmailFactorRepository,
    private readonly otpProvider: OtpProvider,
    private readonly cache: CacheProvider,
    private readonly policyService: PolicyService,
    /** Records challenge outcomes and factor changes. Defaulted, so audit is opt-in. */
    private readonly audit: AuditRecorder = new AuditRecorder(),
  ) {}

  /** Record a dispatched challenge. Never carries the code or the magic-link token. */
  private async auditChallengeIssued(actorId: string, factorId: string, issueMethod: 'code' | 'magiclink', alreadyIssued: boolean) {
    await this.audit.record({
      type: 'email.challenge.issued',
      category: 'login',
      outcome: 'success',
      actorId,
      data: { factorId, issueMethod, alreadyIssued },
    });
  }

  /** Record a refused challenge. Never carries the code or the magic-link token. */
  private async auditChallengeFailed(reason: ChallengeFailureReason, actorId?: string, factorId?: string) {
    await this.audit.record({
      type: 'email.challenge.failed',
      category: 'login',
      outcome: 'failure',
      ...(actorId === undefined ? {} : { actorId }),
      data: { reason, ...(factorId === undefined ? {} : { factorId }) },
    });
  }

  private getChallengeKey(key: string) {
    return `email_factor_challenge_${key}`;
  }

  private getRegistrationKey(key: string) {
    return `email_factor_registration_${key}`;
  }

  /** Counter of wrong codes for one recipient, across every challenge or registration for it. */
  private getRecipientLimit(recipient: string): AttemptLimit {
    return {
      key: `email_factor_attempts_${recipient}`,
      max: this.options.maxAttemptsPerWindow ?? DEFAULT_MAX_ATTEMPTS_PER_WINDOW,
      window: this.options.attemptWindow ?? DEFAULT_ATTEMPT_WINDOW,
    };
  }

  /** Check a submitted code against `payload`, counting it before it is checked. */
  private async checkCode(payload: EmailPayload, code: string, attemptId: string, recipient: string) {
    return await checkGuess(
      this.cache,
      {
        challenge: {
          key: `email_factor_attempts_${attemptId}`,
          max: this.options.maxVerificationAttempts ?? DEFAULT_MAX_VERIFICATION_ATTEMPTS,
          window: Duration.fromObject({ seconds: payload.expiresAt - payload.issuedAt }),
        },
        // A magic link cannot be guessed, so wrong ones must not lock the recipient out.
        ...(payload.verificationMethod === 'code' ? { recipient: this.getRecipientLimit(recipient) } : {}),
      },
      () => this.verifyPayload(payload, code),
    );
  }

  private async lookupRegistration(registrationId: string) {
    const response = await this.cache.get(this.getRegistrationKey(registrationId));
    return response ? (JSON.parse(response) as RegistrationPayload) : undefined;
  }

  private async lookupRegistrationByValue(value: string) {
    const registrationId = await this.cache.get(this.getRegistrationKey(value));
    return registrationId ? await this.lookupRegistration(registrationId) : undefined;
  }

  private async cacheRegistration(value: string, payload: RegistrationPayload, expiration: Duration) {
    const registrationId = payload.id ?? crypto.randomBytes(32).toString('base64url');

    payload.id = registrationId;

    await this.cache.set(this.getRegistrationKey(registrationId), JSON.stringify(payload), expiration);
    await this.cache.set(this.getRegistrationKey(value), registrationId, expiration);

    return registrationId;
  }

  private async lookupChallenge(challengeId: string) {
    const response = await this.cache.get(this.getChallengeKey(challengeId));
    return response ? (JSON.parse(response) as IssuePayload) : undefined;
  }

  /**
   * Cache key of the pending-challenge slot for one actor+factor+method triple.
   *
   * Each verification method gets its own slot, so a pending OTP and a pending
   * magic link for the same factor never displace or shadow one another.
   */
  private getChallengeSlotKey(actorId: string, factorId: string, verificationMethod: 'code' | 'magiclink') {
    return this.getChallengeKey(`${actorId}_${factorId}_${verificationMethod}`);
  }

  private async lookupChallengeByActorAndFactor(actorId: string, factorId: string, verificationMethod: 'code' | 'magiclink') {
    const challengeId = await this.cache.get(this.getChallengeSlotKey(actorId, factorId, verificationMethod));
    return challengeId ? await this.lookupChallenge(challengeId) : undefined;
  }

  private async cacheChallenge(payload: IssuePayload, expiration: Duration) {
    const challengeId = crypto.randomBytes(32).toString('base64url');
    payload.id = challengeId;
    await this.cache.set(this.getChallengeKey(challengeId), JSON.stringify(payload), expiration);
    await this.cache.set(this.getChallengeSlotKey(payload.actorId, payload.factorId, payload.verificationMethod), challengeId, expiration);
    return challengeId;
  }

  private createCode(expiration: Duration) {
    const secret = this.otpProvider.createSecret();
    const issuedAt = DateTime.utc();
    const code = this.otpProvider.generate(secret, {
      type: 'totp',
      periodSeconds: expiration.as('seconds'),
      tokenLength: this.options.tokenLength,
      timestamp: issuedAt,
    });

    return {
      code,
      secret,
      expiresAt: issuedAt.plus(expiration),
      issuedAt,
      expiration,
    };
  }

  private createToken(expiration: Duration) {
    const code = crypto.randomBytes(32).toString('base64url');
    const issuedAt = DateTime.utc();

    return {
      code,
      secret: '',
      expiresAt: issuedAt.plus(expiration),
      issuedAt,
      expiration,
    };
  }

  private createPayload<T extends EmailPayload>(verificationMethod: 'code' | 'magiclink', registrationId?: string) {
    const payload = { verificationMethod, id: registrationId } as T;

    const result = verificationMethod === 'code' ? this.createCode(this.options.otpExpiration) : this.createToken(this.options.magiclinkExpiration);

    const expiresAt = result.expiresAt;
    const issuedAt = result.issuedAt;

    payload.secret = result.secret;
    payload.code = result.code;
    payload.expiresAt = expiresAt.toUnixInteger();
    payload.issuedAt = issuedAt.toUnixInteger();

    return { payload, expiresAt, issuedAt, expiration: result.expiration };
  }

  private verifyPayload(payload: EmailPayload, code: string) {
    if (payload.verificationMethod === 'code') {
      if (
        !this.otpProvider.validate(
          code,
          payload.secret ?? '',
          {
            type: 'totp',
            periodSeconds: payload.expiresAt - payload.issuedAt,
            tokenLength: this.options.tokenLength,
            // The step the code was generated in, with no drift: only the code that was sent is
            // valid, for as long as its challenge is cached.
            timestamp: DateTime.fromSeconds(payload.issuedAt),
          },
          0,
        )
      ) {
        throw httpError(400).withDetails({ code: 'invalid code' });
      }
    } else if (payload.verificationMethod === 'magiclink' && !timingSafeCompare(payload.code, code)) {
      throw httpError(400).withDetails({ code: 'invalid magiclink' });
    }
  }

  private async ensureEmailAllowed(value: string) {
    const policyResult = await this.policyService.check('auth.factor.email.allowed', { value });

    if (!policyResult.allowed) {
      const msg =
        policyResult.reason === 'deny_list'
          ? 'email is not allowed'
          : policyResult.reason === 'invalid_format'
            ? 'invalid email format'
            : policyResult.reason;
      throw httpError(400).withDetails({ value: msg }).withInternalDetails({ value: policyResult.details?.value });
    }

    const domain = value.split('@')[1]!;

    const isInviteOnly = await this.emailFactorRepository.isDomainInviteOnly(domain);
    if (isInviteOnly) {
      throw httpError(403).withDetails({ email: 'Must be invited to register' });
    }

    const existingFactor = await this.emailFactorRepository.findFactor(value);
    if (existingFactor) {
      throw httpError(409).withDetails({ method: 'already registered' });
    }
  }

  /**
   * Initiate email factor registration by generating a verification code or magic link token
   * and caching a short-lived registration payload.
   *
   * The caller is responsible for sending the `code` to the user (e.g. via email).
   * Complete registration by calling {@link createEmailFactorFromRegistration}.
   *
   * Idempotent: if a pending registration is already cached for this email, the
   * existing `registrationId` and `code` are returned and `alreadyRegistered` is
   * set to `true`. Use this flag to throttle "we just emailed you" UX without
   * re-sending the code, or to suppress duplicate notifications.
   *
   * Callers can also supply their own `registrationId` to make the lookup
   * deterministic — useful when the id is allocated upstream (e.g. as part of
   * a longer onboarding state machine).
   *
   * @param value              - The email address to register.
   * @param verificationMethod - `"code"` for a TOTP-style numeric code; `"magiclink"` for a random token.
   * @param registrationId     - Optional caller-supplied id. When set, the method
   *   first checks for a cached registration under this id before falling back to
   *   the email-keyed lookup; on a cache miss it is also used as the id of the
   *   freshly cached registration.
   * @returns `{ registrationId, code, expiresAt, issuedAt, alreadyRegistered }` —
   *   the registration reference, the code/token to send, when the registration
   *   expires, when it was originally issued (useful for "we sent the email N
   *   seconds ago" UX), and whether this call hit a previously-cached pending
   *   registration.
   * @throws HTTP 400 when the email format is invalid or the domain is on the deny list.
   * @throws HTTP 403 when the email's domain is invite-only (per `isDomainInviteOnly`).
   * @throws HTTP 409 when an active factor already exists for the email
   *   (only checked on a fresh registration; cache-hit paths return early).
   */
  async registerEmailFactor(value: string, verificationMethod: 'code' | 'magiclink', registrationId?: string) {
    value = value.trim().toLowerCase();

    const existingRegistration = registrationId ? await this.lookupRegistration(registrationId) : await this.lookupRegistrationByValue(value);
    // Answered only for the recipient it was sent to. Handing it back for another one would let
    // whoever receives that message prove ownership of the first. A request for a link is not
    // answered with a code either.
    if (existingRegistration?.value === value && existingRegistration.verificationMethod === verificationMethod) {
      return {
        registrationId: existingRegistration.id,
        code: existingRegistration.code,
        expiresAt: DateTime.fromSeconds(existingRegistration.expiresAt),
        issuedAt: DateTime.fromSeconds(existingRegistration.issuedAt),
        alreadyRegistered: true,
      };
    }

    await this.ensureEmailAllowed(value);

    const { payload, expiresAt, issuedAt, expiration } = this.createPayload<RegistrationPayload>(verificationMethod, registrationId);

    payload.value = value;
    payload.attemptId = crypto.randomUUID();

    registrationId = await this.cacheRegistration(value, payload, expiration);

    return { registrationId, code: payload.code, expiresAt, issuedAt, alreadyRegistered: false };
  }

  /**
   * Complete email factor registration by verifying the code/token and persisting the factor.
   *
   * A right code spends the registration before the factor is created, so concurrent
   * completions create one factor and the rest get a 404. If creating the factor then
   * fails, the user starts a new registration.
   *
   * @param actorId        - The actor to attach the factor to.
   * @param registrationId - The registration reference returned by {@link registerEmailFactor}.
   * @param code           - The code or magic link token submitted by the user.
   * @returns The newly persisted {@link EmailFactor}.
   * @throws HTTP 404 when the registration has expired, does not exist, or was already completed.
   * @throws HTTP 429 when the registration has had too many wrong codes, which destroys it, or the
   *   email address has had too many across registrations.
   * @throws HTTP 400 when the code/token is invalid.
   */
  async createEmailFactorFromRegistration(actorId: string, registrationId: string, code: string) {
    const payload = await this.lookupRegistration(registrationId);

    if (!payload) {
      throw httpError(404).withDetails({ registrationId: 'not found' });
    }

    const result = await this.checkCode(payload, code, payload.attemptId ?? registrationId, payload.value);
    if (result.outcome === 'rejected') throw result.error;
    if (result.outcome === 'rate_limited') throw httpError(429).withDetails({ code: 'too many attempts' });
    if (result.outcome === 'locked') {
      await this.cache.delete(this.getRegistrationKey(registrationId));
      await this.cache.delete(this.getRegistrationKey(payload.value));
      if (result.attempts !== undefined) {
        await this.audit.record({
          type: 'email.registration.locked',
          category: 'credential',
          outcome: 'failure',
          actorId,
          data: { attempts: result.attempts },
        });
      }
      throw httpError(429).withDetails({ code: 'too many attempts' });
    }

    // The take is the arbiter: of two concurrent completions, only one creates a factor.
    if ((await this.cache.take(this.getRegistrationKey(registrationId))) === null) {
      throw httpError(404).withDetails({ registrationId: 'not found' });
    }
    await this.cache.delete(this.getRegistrationKey(payload.value));

    const factor = await this.emailFactorRepository.createFactor(actorId, payload.value);

    await this.audit.record({
      type: 'email.factor.created',
      category: 'credential',
      outcome: 'success',
      actorId,
      data: { factorId: factor.id },
    });

    return factor;
  }

  /**
   * Initiate an email challenge for an existing, active factor.
   *
   * Generates a code or magic link token and caches a short-lived challenge payload.
   * The caller is responsible for sending the `code` to the `email` address returned.
   * Complete challenge by calling {@link verifyEmailChallenge}.
   *
   * Idempotent **per verification method**: if a pending challenge is already
   * cached for this actor+factor+`issueMethod` triple, the existing `challengeId`
   * and `code` are returned and `alreadyIssued` is set to `true`. Use this flag to
   * suppress duplicate "we just emailed you" notifications.
   *
   * Each method has its own slot, so an OTP and a magic link can be pending for the
   * same factor at once, and asking for a magic link never returns a cached OTP.
   *
   * @param actorId            - The actor that owns the factor.
   * @param factorId           - The id of the email factor to verify against.
   * @param issueMethod - `"code"` or `"magiclink"`.
   * @returns `{ email, challengeId, code, expiresAt, issuedAt, alreadyIssued }` —
   *   the verified email address, challenge reference, code/token to send,
   *   when the challenge expires and was originally issued (both as Luxon
   *   `DateTime`s), and whether this call hit a previously-cached pending
   *   challenge.
   * @throws HTTP 404 when the factor does not exist or is not active.
   */
  async issueEmailChallenge(actorId: string, factorId: string, issueMethod: 'code' | 'magiclink') {
    const factor = await this.emailFactorRepository.getFactor(actorId, factorId);
    if (!factor || !factor.active) {
      throw httpError(404).withDetails({ factorId: 'not found' });
    }
    const email = factor.value;

    const existingChallenge = await this.lookupChallengeByActorAndFactor(actorId, factorId, issueMethod);
    if (existingChallenge) {
      await this.auditChallengeIssued(actorId, factorId, issueMethod, true);
      return {
        email,
        challengeId: existingChallenge.id,
        code: existingChallenge.code,
        expiresAt: DateTime.fromSeconds(existingChallenge.expiresAt),
        issuedAt: DateTime.fromSeconds(existingChallenge.issuedAt),
        alreadyIssued: true,
      };
    }

    const { payload, expiresAt, issuedAt, expiration } = this.createPayload<IssuePayload>(issueMethod);

    payload.actorId = actorId;
    payload.factorId = factorId;

    const challengeId = await this.cacheChallenge(payload, expiration);

    await this.auditChallengeIssued(actorId, factorId, issueMethod, false);

    return { email, challengeId, code: payload.code, expiresAt, issuedAt, alreadyIssued: false };
  }

  /**
   * Complete an email challenge.
   *
   * On success the cached challenge entries (under both the challenge id and the
   * actor+factor+method slot) are deleted so the code/token cannot be replayed. A
   * pending challenge for the *other* method on the same factor is left untouched.
   *
   * The factor is re-loaded and re-checked for `active = true` before the code
   * is verified, so a factor deactivated between {@link issueEmailChallenge}
   * and this call cannot be used to authenticate.
   *
   * @param challengeId - The challenge reference returned by {@link issueEmailChallenge}.
   * @param code           - The code or magic link token submitted by the user.
   * @param method         - Optional expected verification method. When supplied, a
   *   challenge issued under the other method is rejected as if it did not exist, so
   *   a route that only serves one flow (a magic link callback, say) cannot be used to
   *   guess at the other's code. Omit it to accept whichever method the challenge was
   *   issued under.
   * @returns The verified {@link EmailFactor}.
   * @throws HTTP 404 when the challenge has expired, does not exist, or was issued
   *   under a verification method other than `method`.
   * @throws HTTP 401 (`WWW-Authenticate: Bearer error="invalid_factor"`) when
   *   the factor has been deleted or deactivated since the challenge was issued.
   * @throws HTTP 400 when the code/token is invalid.
   * @throws HTTP 429 when the challenge has had too many wrong codes, which destroys it, or the
   *   factor has had too many across challenges.
   */
  async verifyEmailChallenge(challengeId: string, code: string, method?: 'code' | 'magiclink') {
    const payload = await this.lookupChallenge(challengeId);
    if (!payload) {
      await this.auditChallengeFailed('challenge_not_found');
      throw httpError(404).withDetails({ challengeId: 'not found' });
    }

    // A method mismatch is reported as a miss, and checked before the factor lookup and the
    // code check, so a cross-method probe neither burns an attempt nor reveals factor state.
    if (method && payload.verificationMethod !== method) {
      // Recorded under its real reason even though the caller is told "not found":
      // the anti-probing lie is for the client, not for the audit trail.
      await this.auditChallengeFailed('method_mismatch', payload.actorId, payload.factorId);
      throw httpError(404).withDetails({ challengeId: 'not found' });
    }

    const factor = await this.emailFactorRepository.getFactor(payload.actorId, payload.factorId);
    if (!factor || !factor.active) {
      await this.auditChallengeFailed('no_active_factor', payload.actorId, payload.factorId);
      throw unauthorizedError('Bearer error="invalid_factor"');
    }

    const result = await this.checkCode(payload, code, challengeId, `${payload.actorId}_${payload.factorId}`);
    if (result.outcome === 'rate_limited') {
      await this.auditChallengeFailed('rate_limited', payload.actorId, payload.factorId);
      throw httpError(429).withDetails({ code: 'too many attempts' });
    }
    if (result.outcome === 'rejected') {
      await this.auditChallengeFailed('invalid_code', payload.actorId, payload.factorId);
      throw result.error;
    }
    if (result.outcome === 'locked') {
      await this.lockChallenge(challengeId, payload, result.attempts);
    }

    // The take is the arbiter: of two concurrent correct submissions, only one verifies.
    if ((await this.cache.take(this.getChallengeKey(challengeId))) === null) {
      await this.auditChallengeFailed('challenge_not_found', payload.actorId, payload.factorId);
      throw httpError(404).withDetails({ challengeId: 'not found' });
    }
    await this.cache.delete(this.getChallengeSlotKey(payload.actorId, payload.factorId, payload.verificationMethod));

    await this.audit.record({
      type: 'email.challenge.verified',
      category: 'login',
      outcome: 'success',
      actorId: payload.actorId,
      data: { factorId: factor.id, issueMethod: payload.verificationMethod },
    });

    return factor;
  }

  /**
   * Destroy a challenge that has had its last attempt and refuse with a 429, so it
   * cannot be guessed at for the rest of its TTL. `attempts` is absent for a guess
   * that arrived after the last one, which was not checked and is not recorded again.
   */
  private async lockChallenge(challengeId: string, payload: IssuePayload, attempts?: number): Promise<never> {
    await this.cache.delete(this.getChallengeKey(challengeId));
    await this.cache.delete(this.getChallengeSlotKey(payload.actorId, payload.factorId, payload.verificationMethod));
    if (attempts !== undefined) {
      await this.auditChallengeFailed('invalid_code', payload.actorId, payload.factorId);
      await this.audit.record({
        type: 'email.challenge.locked',
        category: 'login',
        outcome: 'failure',
        actorId: payload.actorId,
        data: { factorId: payload.factorId, attempts },
      });
    }
    throw httpError(429).withDetails({ code: 'too many attempts' });
  }

  /**
   * Check whether a challenge is still pending (i.e. cached and not yet expired).
   *
   * Useful for UI flows that want to skip re-issuing a code when the user has merely
   * navigated away and come back to the verification screen.
   *
   * @param challengeId - The challenge reference returned by {@link issueEmailChallenge}.
   * @returns `true` if the challenge exists and has not expired, `false` otherwise.
   */
  async hasPendingChallenge(challengeId: string) {
    return (await this.lookupChallenge(challengeId)) !== undefined;
  }

  /**
   * Check whether a registration is still pending (i.e. cached and not yet expired).
   *
   * @param registrationId - The registration reference returned by {@link registerEmailFactor}.
   * @returns `true` if the registration exists and has not expired, `false` otherwise.
   */
  async hasPendingRegistration(registrationId: string) {
    return (await this.lookupRegistration(registrationId)) !== undefined;
  }

  /**
   * Persist an email factor directly, bypassing the registration/verification flow.
   *
   * Suitable for trusted callers (e.g. invite acceptance, admin tooling) where the
   * email has already been verified out-of-band. Normalises `value` and runs the
   * `email.allowed` policy plus the invite-only domain check, but skips OTP/magic-link
   * verification.
   *
   * @throws HTTP 400 when the email fails policy validation.
   * @throws HTTP 403 when the email's domain is invite-only.
   * @throws HTTP 409 when an email factor for `value` already exists.
   */
  async createFactor(actorId: string, value: string) {
    value = value.trim().toLowerCase();

    await this.ensureEmailAllowed(value);

    const factor = await this.emailFactorRepository.createFactor(actorId, value);
    await this.audit.record({
      type: 'email.factor.created',
      category: 'credential',
      outcome: 'success',
      actorId,
      data: { factorId: factor.id },
    });

    return factor;
  }

  /** Check whether registration is gated by an invite for the given domain. Domain is normalized (trimmed and lowercased). */
  async isDomainInviteOnly(domain: string) {
    domain = domain.trim().toLowerCase();
    return await this.emailFactorRepository.isDomainInviteOnly(domain);
  }

  /** Retrieve an email factor by id, scoped to the owning actor. */
  async getFactor(actorId: string, factorId: string) {
    return await this.emailFactorRepository.getFactor(actorId, factorId);
  }

  /** List email factors for an actor. Pass `active` to filter by activation state. */
  async listFactors(actorId: string, active?: boolean) {
    return await this.emailFactorRepository.listFactors(actorId, active);
  }

  /** Find an email factor by email address. Lookup is global, not per-actor — email is unique system-wide. Value is normalized before lookup. Returns `undefined` when no match exists. */
  async findFactor(value: string) {
    value = value.trim().toLowerCase();
    return await this.emailFactorRepository.findFactor(value);
  }

  /** Permanently remove an email factor. */
  async deleteFactor(actorId: string, factorId: string) {
    const result = await this.emailFactorRepository.deleteFactor(actorId, factorId);
    await this.audit.record({ type: 'email.factor.deleted', category: 'credential', outcome: 'success', actorId, data: { factorId } });

    return result;
  }
}
