import { Injectable } from 'injectkit';
import { toDataURL } from 'qrcode';
import { type OtpOptions, OtpProvider } from '../../providers/otp.provider.js';
import { AuditRecorder } from '../../audit/audit.recorder.js';
import { type AttemptLimit, claimAttempt, clearAttempts } from '../attempt.limiter.js';
import { type AuthenticatorFactor, AuthenticatorFactorRepository } from './authenticator.factor.repository.js';
import { httpError, unauthorizedError } from '@maroonedsoftware/errors';
import { EncryptionProvider } from '@maroonedsoftware/encryption';
import { DateTime, Duration } from 'luxon';
import { CacheProvider } from '@maroonedsoftware/cache';
import crypto from 'node:crypto';
import { canCompleteSetup, canResumeSetup, hashSetupBinding } from '../setup.binding.js';

/** Default number of failed validation attempts allowed within the window before further attempts are blocked. */
const DEFAULT_MAX_VALIDATION_ATTEMPTS = 5;
/** Default sliding window over which failed validation attempts are counted. */
const DEFAULT_VALIDATION_ATTEMPT_WINDOW = Duration.fromDurationLike({ minutes: 5 });
/** Counter/period steps either side of the current one that {@link OtpProvider.validate} accepts. */
const DEFAULT_VALIDATION_DRIFT_WINDOW = 1;
/** TOTP period assumed when a factor does not carry one, matching {@link defaultOtpOptions}. */
const DEFAULT_TOTP_PERIOD_SECONDS = 30;

/**
 * Configuration options for {@link AuthenticatorFactorService}.
 */
@Injectable()
export class AuthenticatorFactorServiceOptions {
  constructor(
    /** The issuer name embedded in provisioning URIs (shown in the authenticator app). */
    public readonly issuer: string,
    /** How long a pending registration stays valid before it must be completed. */
    public readonly registrationExpiration: Duration = Duration.fromDurationLike({ minutes: 30 }),
    /** How long a validated factor session remains cached. */
    public readonly factorExpiration: Duration = Duration.fromDurationLike({ hours: 4 }),
    /** Maximum number of failed code validations allowed per actor+factor within {@link validationAttemptWindow} before further attempts are blocked. Defaults to 5. */
    public readonly maxValidationAttempts: number = DEFAULT_MAX_VALIDATION_ATTEMPTS,
    /** Sliding window over which failed code validations are counted. Defaults to 5 minutes. */
    public readonly validationAttemptWindow: Duration = DEFAULT_VALIDATION_ATTEMPT_WINDOW,
    /** Default OTP algorithm options applied when none are supplied per-call. */
    public readonly defaults: OtpOptions = {
      type: 'totp',
      algorithm: 'sha1',
      counter: 0,
      periodSeconds: 30,
      tokenLength: 6,
    },
  ) {}
}

type RegistrationPayload = {
  id: string;
  actorId: string;
  label?: string;
  secretHash: string;
  expiresAt: number;
  issuedAt: number;
  otpOptions: OtpOptions;
  uri: string;
  /**
   * SHA-256 of the caller's binding, when the setup was started with one. Absent
   * on unbound setups and on setups cached by releases that had no bindings.
   */
  bindingHash?: string;
  /**
   * Written by earlier releases, which cached the QR code PNG alongside the URI.
   * No longer written or read: the QR code is rebuilt from {@link uri} on demand.
   */
  qrCode?: string;
};

/**
 * Manages the lifecycle of TOTP/HOTP authenticator app factors.
 *
 * **Registration flow:**
 * 1. Call {@link registerAuthenticatorFactor} — generates a secret, returns a QR code URI
 *    and a `registrationId`. Display the QR code to the user so they can scan it into
 *    their authenticator app.
 * 2. Call {@link createAuthenticatorFactorFromRegistration} with the code the user enters —
 *    verifies the code and persists the factor.
 *
 * **Verification flow:**
 * - Call {@link validateFactor} with the actor id, factor id, and the current TOTP code.
 *
 * The OTP secret is stored encrypted via {@link EncryptionProvider} and is never
 * persisted in plaintext.
 */
@Injectable()
export class AuthenticatorFactorService {
  constructor(
    private readonly options: AuthenticatorFactorServiceOptions,
    private readonly otpProvider: OtpProvider,
    private readonly authenticatorFactorRepository: AuthenticatorFactorRepository,
    private readonly encryptionProvider: EncryptionProvider,
    private readonly cache: CacheProvider,
    /** Records enrolment and validation outcomes. Defaulted, so audit is opt-in. */
    private readonly audit: AuditRecorder = new AuditRecorder(),
  ) {}

  private getRegistrationKey(key: string) {
    return `authenticator_factor_registration_${key}`;
  }

  private getAttemptKey(actorId: string, factorId: string) {
    return `authenticator_factor_attempts_${actorId}_${factorId}`;
  }

  private getConsumedKey(actorId: string, factorId: string, counter: number) {
    return `authenticator_factor_consumed_${actorId}_${factorId}_${counter}`;
  }

  private async cacheRegistration(payload: RegistrationPayload, expiration: Duration) {
    const registrationId = payload.id ?? crypto.randomBytes(32).toString('base64url');

    payload.id = registrationId;

    // One open setup per actor: the setup the actor pointer names is superseded
    // by this one, so drop it rather than leave its encrypted secret cached until
    // it expires. Without this, a caller that supplies a fresh id on every call
    // grows the cache by one setup per call.
    const actorKey = this.getRegistrationKey(payload.actorId);
    const previousId = await this.cache.get(actorKey);
    if (previousId && previousId !== registrationId) {
      await this.cache.delete(this.getRegistrationKey(previousId));
    }

    await this.cache.set(this.getRegistrationKey(registrationId), JSON.stringify(payload), expiration);
    await this.cache.set(actorKey, registrationId, expiration);

    return registrationId;
  }

  /**
   * Drop the actor's open-registration pointer, but only while it still names
   * `registrationId`. A newer registration started meanwhile owns the pointer,
   * and deleting it would leave that registration unreachable by actor.
   */
  private async clearActorPointer(actorId: string, registrationId: string) {
    const actorKey = this.getRegistrationKey(actorId);
    if ((await this.cache.get(actorKey)) === registrationId) {
      await this.cache.delete(actorKey);
    }
  }

  private async lookupRegistration(registrationId: string) {
    const response = await this.cache.get(this.getRegistrationKey(registrationId));

    return response ? (JSON.parse(response) as RegistrationPayload) : undefined;
  }

  private async lookupRegistrationByActorId(actorId: string) {
    const registrationId = await this.cache.get(this.getRegistrationKey(actorId));
    return registrationId ? await this.lookupRegistration(registrationId) : undefined;
  }

  /**
   * Initiate authenticator factor registration by generating a TOTP secret, an
   * `otpauth://` provisioning URI, and a QR code data URL.
   *
   * Display the QR code to the user so they can scan it into their authenticator app,
   * then call {@link createAuthenticatorFactorFromRegistration} with the code they enter.
   *
   * Each actor has at most one open registration. A call either resumes it,
   * returning the cached secret and URI (with the QR code rebuilt from the URI)
   * and `alreadyRegistered: true`, or supersedes it: the open registration is
   * deleted, so its id answers 404 at {@link createAuthenticatorFactorFromRegistration},
   * and a fresh secret is issued with `alreadyRegistered: false`.
   *
   * The open registration is resumed only for the caller that started it:
   * - with a `binding`, when the registration was started with the same binding;
   * - without one, when the caller names it by its `registrationId` and it was
   *   started without a binding.
   *
   * An id-less call with no binding therefore always issues a fresh secret. The
   * actor alone does not identify the caller, since every session of the
   * account shares it, so returning the open secret on the actor's say-so would
   * hand one session's secret to another. Pass a binding (for example a digest
   * of the session token) to let the same session re-render the same QR code on
   * repeat visits without invalidating the secret the user may have scanned.
   *
   * @param actorId        - The actor registering the factor.
   * @param label          - Optional human-readable label for the factor (e.g.
   *   "Personal phone"). Stored on the {@link AuthenticatorFactor} and shown
   *   wherever the actor's factors are listed.
   * @param options        - OTP options to override the service defaults (algorithm, period, etc.).
   *   Ignored on a cache hit.
   * @param registrationId - Optional caller-supplied id. When set, the method
   *   first checks for a cached registration under this id before falling back
   *   to the actor-keyed lookup; on a cache miss it is also used as the id of
   *   the freshly cached registration, which supersedes the actor's previous one.
   *   A registration of another actor's is refused.
   * @param binding        - Optional opaque string tying the registration to the
   *   caller, such as a digest of the session token. Only its SHA-256 is cached.
   *   Pass the same value to {@link createAuthenticatorFactorFromRegistration}.
   * @returns `{ registrationId, secret, uri, qrCode, expiresAt, issuedAt, alreadyRegistered }` —
   *   the registration reference, the raw secret (for manual entry), the
   *   provisioning URI, the QR code as a data URL, when the registration
   *   expires and was originally issued (both as Luxon `DateTime`s), and
   *   whether this call hit a previously-cached pending registration.
   * @throws HTTP 400 when `registrationId` names another actor's pending registration.
   */
  async registerAuthenticatorFactor(actorId: string, label?: string, options?: OtpOptions, registrationId?: string, binding?: string) {
    const existingRegistration = registrationId ? await this.lookupRegistration(registrationId) : await this.lookupRegistrationByActorId(actorId);
    // An id names one actor's registration. Another actor's id is refused
    // rather than answered with its secret or overwritten with a new one.
    if (existingRegistration && existingRegistration.actorId !== actorId) {
      throw httpError(400).withDetails({ registrationId: 'invalid registration' });
    }
    if (existingRegistration && canResumeSetup(existingRegistration.bindingHash, binding, registrationId !== undefined)) {
      return {
        registrationId: existingRegistration.id,
        secret: this.encryptionProvider.decrypt(existingRegistration.secretHash),
        uri: existingRegistration.uri,
        qrCode: await toDataURL(existingRegistration.uri),
        expiresAt: DateTime.fromSeconds(existingRegistration.expiresAt),
        issuedAt: DateTime.fromSeconds(existingRegistration.issuedAt),
        alreadyRegistered: true,
      };
    }

    const otpOptions = { ...this.options.defaults, ...options };

    const secret = this.otpProvider.createSecret();

    const secretHash = this.encryptionProvider.encrypt(secret);

    const issuedAt = DateTime.utc();
    const expiresAt = issuedAt.plus(this.options.registrationExpiration);

    const uri = this.otpProvider.generateURI(secret, otpOptions, { issuer: this.options.issuer });

    const qrCode = await toDataURL(uri);

    const payload = {
      id: registrationId,
      actorId,
      label,
      secretHash,
      expiresAt: expiresAt.toUnixInteger(),
      issuedAt: issuedAt.toUnixInteger(),
      otpOptions,
      uri,
      ...(binding === undefined ? {} : { bindingHash: hashSetupBinding(binding) }),
    } as RegistrationPayload;

    registrationId = await this.cacheRegistration(payload, this.options.registrationExpiration);

    // The secret is provisioned but not yet a live factor, so this is not an
    // enrolment. Never record the secret, the URI, or the QR code: all three
    // carry it.
    await this.audit.record({
      type: 'authenticator.registered',
      category: 'credential',
      outcome: 'success',
      actorId,
      data: { ...(label === undefined ? {} : { label }) },
    });

    return { registrationId, secret, uri, qrCode, expiresAt, issuedAt, alreadyRegistered: false };
  }

  /**
   * Complete authenticator factor registration by verifying the first TOTP code
   * and persisting the factor.
   *
   * On success the cached registration is deleted so the secret cannot be
   * replayed, and so is the actor's pointer to it, unless a newer registration
   * has taken the pointer over in the meantime.
   *
   * A registration superseded by a later {@link registerAuthenticatorFactor}
   * call for the same actor is gone from the cache and answers 404, like an
   * expired one. Registrations cached by earlier releases, which also stored
   * the QR code, still complete.
   *
   * A registration started with a `binding` completes only with the same
   * binding. One started without a binding, including one cached by a release
   * that had no bindings, completes whatever `binding` is passed.
   *
   * A right code spends the registration before the factor is created, so concurrent
   * completions create one factor and the rest get a 404. If creating the factor then
   * fails, the user starts a new registration.
   *
   * @param actorId        - The actor completing the registration (must match the
   *   actor that initiated it).
   * @param registrationId - The registration reference from {@link registerAuthenticatorFactor}.
   * @param code           - The current TOTP code from the user's authenticator app.
   * @param binding        - The binding the registration was started with, if any.
   * @returns The newly persisted {@link AuthenticatorFactor}.
   * @throws HTTP 404 when the registration has expired or does not exist.
   * @throws HTTP 400 when `actorId` does not match the registration, or when the
   *   registration was started with a binding and `binding` does not match it.
   * @throws HTTP 401 when the code is invalid.
   */
  async createAuthenticatorFactorFromRegistration(actorId: string, registrationId: string, code: string, binding?: string) {
    const payload = await this.lookupRegistration(registrationId);
    if (!payload) {
      throw httpError(404).withDetails({ registrationId: 'not found' });
    }

    if (payload.actorId !== actorId) {
      throw httpError(400).withDetails({ actorId: 'invalid actor' });
    }

    // Checked before the code, so a caller without the binding learns nothing
    // about whether a code would have been accepted.
    if (!canCompleteSetup(payload.bindingHash, binding)) {
      throw httpError(400).withDetails({ binding: 'invalid binding' });
    }

    const secret = this.encryptionProvider.decrypt(payload.secretHash);

    const matchedCounter = this.otpProvider.validateWithCounter(code, secret, payload.otpOptions);
    if (matchedCounter === undefined) {
      throw unauthorizedError('Bearer error="invalid_code"');
    }

    // The take is the arbiter: of two concurrent completions, only one creates a factor.
    if ((await this.cache.take(this.getRegistrationKey(registrationId))) === null) {
      throw httpError(404).withDetails({ registrationId: 'not found' });
    }
    await this.clearActorPointer(payload.actorId, registrationId);

    const factor = await this.authenticatorFactorRepository.createFactor(actorId, {
      ...payload.otpOptions,
      // The enrolment code is spent, so an HOTP factor starts at the one after it.
      ...(payload.otpOptions.type === 'hotp' ? { counter: matchedCounter + 1 } : {}),
      secretHash: payload.secretHash,
      label: payload.label,
    });

    // `privilege`: a new second factor raises the assurance every future session
    // can reach.
    await this.audit.record({
      type: 'authenticator.enrolled',
      category: 'privilege',
      outcome: 'success',
      actorId,
      data: { factorId: factor.id, ...(payload.label === undefined ? {} : { label: payload.label }) },
    });

    return factor;
  }

  /**
   * Check whether a registration is still pending (i.e. cached and not yet expired).
   *
   * Useful for UI flows that want to re-display the QR code or guide the user back to
   * {@link createAuthenticatorFactorFromRegistration} without re-issuing a new secret.
   *
   * @param registrationId - The registration reference from {@link registerAuthenticatorFactor}.
   * @returns `true` if the registration exists and has not expired, `false` otherwise.
   */
  async hasPendingRegistration(registrationId: string) {
    return (await this.lookupRegistration(registrationId)) !== undefined;
  }

  /**
   * Verify a TOTP/HOTP code against an existing authenticator factor.
   *
   * @param actorId  - The actor that owns the factor.
   * @param factorId - The factor record id to validate against.
   * @param code     - The current OTP code from the user's authenticator app.
   * A short-lived, per-actor+factor failed-attempt counter bounds how many
   * invalid codes may be tried within {@link AuthenticatorFactorServiceOptions.validationAttemptWindow}
   * (default 5 attempts per 5 minutes). Once the budget is exhausted further
   * attempts are blocked with a 429 until the window elapses; a successful
   * validation clears the counter.
   *
   * A code can only be used once. HOTP factors have their stored `counter` advanced
   * past the step that matched. The matched step is also recorded in cache for the
   * length of the TOTP drift window, so a code replayed while it would still
   * validate, or submitted twice at once, is rejected as invalid.
   *
   * @returns The verified {@link AuthenticatorFactor}.
   * @throws HTTP 401 when the factor does not exist, is inactive, or the code is invalid or already used.
   * @throws HTTP 429 when too many failed attempts have been made within the window.
   */
  async validateFactor(actorId: string, factorId: string, code: string) {
    const factor = await this.authenticatorFactorRepository.getFactor(actorId, factorId);
    if (!factor || !factor.active) {
      await this.audit.record({
        type: 'authenticator.validation.failed',
        category: 'login',
        outcome: 'failure',
        actorId,
        data: { factorId, reason: 'no_active_factor' },
      });
      throw unauthorizedError('Bearer error="invalid_factor"');
    }

    const limit: AttemptLimit = {
      key: this.getAttemptKey(actorId, factorId),
      max: this.options.maxValidationAttempts ?? DEFAULT_MAX_VALIDATION_ATTEMPTS,
      window: this.options.validationAttemptWindow ?? DEFAULT_VALIDATION_ATTEMPT_WINDOW,
    };
    // Counted before the code is checked, so parallel guesses cannot outrun the limit.
    const attempt = await claimAttempt(this.cache, limit);
    if (attempt === undefined) {
      await this.audit.record({ type: 'authenticator.validation.rate_limited', category: 'login', outcome: 'failure', actorId, data: { factorId } });
      throw httpError(429).withDetails({ code: 'too many attempts' });
    }

    const secret = this.encryptionProvider.decrypt(factor.secretHash);

    const matchedCounter = this.otpProvider.validateWithCounter(code, secret, factor);
    if (matchedCounter === undefined) {
      await this.audit.record({
        type: 'authenticator.validation.failed',
        category: 'login',
        outcome: 'failure',
        actorId,
        data: { factorId, reason: 'invalid_code' },
      });
      throw unauthorizedError('Bearer error="invalid_code"');
    }

    // `add` is set-if-absent, so a concurrent second use of the same code loses the
    // race and is rejected. For TOTP the marker is also what bounds replay, since its
    // counter comes from the clock; an HOTP counter is advanced below.
    const consumedKey = this.getConsumedKey(actorId, factorId, matchedCounter);
    const claimed = await this.cache.add(consumedKey, '1', { ttl: this.getConsumedTtl(factor) });
    if (!claimed) {
      // Its own event, not an invalid_code: a correct-but-replayed code means
      // someone observed a valid one, which is interception rather than a typo.
      await this.audit.record({ type: 'authenticator.validation.replayed', category: 'login', outcome: 'failure', actorId, data: { factorId } });
      throw unauthorizedError('Bearer error="invalid_code"');
    }

    if (factor.type === 'hotp') {
      // Advance past the step that just matched so the same code cannot be
      // presented again. Without this an HOTP code stays valid indefinitely.
      await this.authenticatorFactorRepository.updateFactorCounter(actorId, factorId, matchedCounter + 1);
    }

    await clearAttempts(this.cache, limit, attempt);

    await this.audit.record({ type: 'authenticator.validated', category: 'login', outcome: 'success', actorId, data: { factorId } });

    return factor;
  }

  /**
   * How long a consumed TOTP step is remembered. Covers the matched step plus the
   * drift window either side of it, so a code cannot be replayed for as long as it
   * would otherwise still validate.
   */
  private getConsumedTtl(factor: AuthenticatorFactor) {
    const periodSeconds = factor.periodSeconds ?? DEFAULT_TOTP_PERIOD_SECONDS;
    return Duration.fromObject({ seconds: periodSeconds * (DEFAULT_VALIDATION_DRIFT_WINDOW * 2 + 1) });
  }

  /** Retrieve an authenticator factor by id, scoped to the owning actor. Returns `undefined` when no match exists. */
  async getFactor(actorId: string, factorId: string) {
    return this.authenticatorFactorRepository.getFactor(actorId, factorId);
  }

  /** List authenticator factors for an actor. Pass `active` to filter by activation state. */
  async listFactors(actorId: string, active?: boolean) {
    return this.authenticatorFactorRepository.listFactors(actorId, active);
  }

  /** Look up an actor's authenticator factor by its human-readable label. Returns `undefined` when no match exists. */
  async lookupFactor(actorId: string, label: string) {
    return await this.authenticatorFactorRepository.lookupFactor(actorId, label);
  }

  /**
   * Delete an authenticator factor.
   *
   * @param actorId  - The actor that owns the factor.
   * @param factorId - The factor record id to delete.
   */
  async deleteFactor(actorId: string, factorId: string) {
    await this.authenticatorFactorRepository.deleteFactor(actorId, factorId);
    // An auditor cares about an MFA factor disappearing at least as much as one
    // appearing.
    await this.audit.record({ type: 'authenticator.factor.deleted', category: 'privilege', outcome: 'success', actorId, data: { factorId } });
  }
}
