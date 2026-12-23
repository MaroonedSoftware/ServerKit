import crypto from 'node:crypto';
import { Injectable } from 'injectkit';
import { AuditRecorder } from '../../audit/audit.recorder.js';
import type { FederatedEmailTrust, FederatedFailureReason } from '../../audit/federated.audit.event.js';
import { DateTime, Duration } from 'luxon';
import * as openidClient from 'openid-client';
import { CacheProvider } from '@maroonedsoftware/cache';
import { EncryptionProvider } from '@maroonedsoftware/encryption';
import { httpError, unauthorizedError } from '@maroonedsoftware/errors';
import { Logger } from '@maroonedsoftware/logger';
import { PolicyService } from '@maroonedsoftware/policies';
import { OidcProviderRegistry } from '../../providers/oidc.provider.js';
import { AuthorizationCallbackParams } from '../authorization.callback.types.js';
import { OidcFactor, OidcFactorRepository } from './oidc.factor.repository.js';

/**
 * Normalized profile extracted from the IdP's id_token claims and `/userinfo`
 * response. Raw claims are preserved on `rawClaims` for app-specific extensions.
 */
export type OidcProfile = {
  /** Provider name that issued the profile (e.g. `"google"`). */
  provider: string;
  /** `sub` claim — stable per (provider, end-user). */
  subject: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  picture?: string;
  /**
   * `amr` claim: the authentication methods the IdP used (RFC 8176 values such as `pwd`,
   * `mfa`, `otp`, `hwk`). Only string entries are kept; `undefined` when the IdP sent none.
   */
  amr?: string[];
  /** `acr` claim: the authentication context class the IdP says it satisfied. */
  acr?: string;
  /**
   * `auth_time` claim: when the end-user last actively authenticated at the IdP, in UTC.
   * Always present when the flow asked for `max_age` (it is required and checked then).
   */
  authTime?: DateTime;
  /** Union of id_token claims and /userinfo response. /userinfo overrides on conflict. */
  rawClaims: Record<string, unknown>;
};

/**
 * Why a flow is being run.
 *
 * - `sign-in`: resolve the identity to an actor, auto-linking or staging a new user.
 * - `link`: attach the identity to the signed-in `actorId`.
 * - `step-up`: re-authenticate the signed-in `actorId` at the IdP (typically with
 *   `max_age: 0`) and return fresh claims. Nothing is linked or created.
 */
export type OidcAuthorizationIntent = 'sign-in' | 'link' | 'step-up';

/**
 * Per-request authorization request parameters for {@link OidcFactorService.beginAuthorization}.
 *
 * Merged over the provider's {@link OidcProviderConfig.authorizeParams}, so a request value
 * wins on a conflict. Only these keys are forwarded; the protocol parameters the service owns
 * (`state`, `nonce`, PKCE, `redirect_uri`, `scope`) cannot be overridden from here.
 */
export type OidcAuthorizeParams = {
  /** Hint to the IdP about the identifier the user will sign in with, typically their email. */
  login_hint?: string;
  /**
   * Maximum seconds since the user last actively authenticated at the IdP. `0` forces a fresh
   * authentication. When set (here or in the provider's `authorizeParams`), the id_token must
   * carry `auth_time` within that window or {@link OidcFactorService.completeAuthorization} fails.
   */
  max_age?: number;
  /** Space-separated `prompt` values, e.g. `login`, `consent`, `select_account`. */
  prompt?: string;
  /** Space-separated requested `acr` values, in order of preference. */
  acr_values?: string;
};

const AUTHORIZE_PARAM_KEYS = ['login_hint', 'max_age', 'prompt', 'acr_values'] as const;

/**
 * Result of a successful authorization callback.
 *
 * - `signed-in` — `(provider, subject)` already mapped to an actor; the session
 *   should be issued for `actorId`.
 * - `linked` — a factor was created during this call (either because `intent='link'`,
 *   or because the IdP returned a verified email that matched an existing actor).
 * - `new-user` — no existing actor was found. The caller should create an actor
 *   then call {@link OidcFactorService.createFactorFromAuthorization} with `authorizationId`.
 *   `emailConflict` is set when an actor with the same email exists but the email
 *   is unverified at the IdP — the UI should require the user to sign in to that
 *   account before linking the new provider.
 * - `stepped-up` — only for `intent: 'step-up'`: the identity belongs to a factor of the
 *   stepping-up actor. The profile carries fresh `amr` / `acr` / `authTime`; no factor was
 *   created, linked, or updated, and the caller decides what the re-authentication grants.
 *
 * Every variant carries the `intent` the flow began with, so a callback can tell a
 * link completing (keep the caller's current session) from a sign-in (mint one).
 * A `link` whose `(provider, subject)` already belongs to the linking actor answers
 * `signed-in` with `intent: 'link'`; one that belongs to another actor is refused
 * with a 409 and never reaches a result.
 */
export type OidcAuthorizationResult =
  | {
      kind: 'signed-in';
      intent: 'sign-in' | 'link';
      actorId: string;
      factorId: string;
      profile: OidcProfile;
      redirectAfter?: string;
    }
  | {
      kind: 'linked';
      intent: 'sign-in' | 'link';
      actorId: string;
      factorId: string;
      profile: OidcProfile;
      redirectAfter?: string;
    }
  | {
      kind: 'new-user';
      intent: 'sign-in' | 'link';
      authorizationId: string;
      profile: OidcProfile;
      emailConflict?: { actorId: string; reason: 'unverified-email' };
      redirectAfter?: string;
    }
  | {
      kind: 'stepped-up';
      intent: 'step-up';
      actorId: string;
      factorId: string;
      profile: OidcProfile;
      redirectAfter?: string;
    };

type StoredAuthorizationState = {
  provider: string;
  state: string;
  nonce: string;
  codeVerifier: string;
  intent: OidcAuthorizationIntent;
  actorId?: string;
  redirectAfter?: string;
  /** Effective `max_age` sent to the IdP, in seconds; enforced against `auth_time` on completion. */
  maxAge?: number;
  issuedAt: number;
  expiresAt: number;
};

type StoredPendingAuthorization = {
  authorizationId: string;
  provider: string;
  profile: OidcProfile;
  refreshToken?: string;
  refreshTokenExpiresAt?: number;
  redirectAfter?: string;
  expiresAt: number;
};

/**
 * Implemented by the consuming app to bridge OIDC sign-in to whatever
 * primary-account lookup the app uses (e.g. an email factor table).
 *
 * Used by {@link OidcFactorService} to auto-link a fresh OIDC factor to an
 * existing actor when the IdP returns a verified email that matches an account.
 *
 * Return `undefined` for ambiguity — the service treats a missing actor as
 * "no auto-link", forcing the caller through the explicit new-user / link flow.
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface OidcActorEmailLookup {
  findActorByEmail(email: string): Promise<string | undefined>;
}

@Injectable()
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export abstract class OidcActorEmailLookup implements OidcActorEmailLookup {}

/** Default for {@link OidcFactorServiceOptions.maxRedirectAfterLength}: ample for an in-app path and query. */
const DEFAULT_MAX_REDIRECT_AFTER_LENGTH = 2048;

/**
 * Configuration options for {@link OidcFactorService}.
 */
@Injectable()
export class OidcFactorServiceOptions {
  constructor(
    /** How long a state record (the round-trip between authorize and callback) lives. */
    public readonly stateExpiration: Duration = Duration.fromDurationLike({ minutes: 10 }),
    /** How long a pending `new-user` authorization survives before the caller must complete it. */
    public readonly pendingAuthorizationExpiration: Duration = Duration.fromDurationLike({ minutes: 30 }),
    /**
     * How long a stashed post-completion exchange (see
     * {@link OidcFactorService.stashAuthenticatedExchange}) survives before the
     * caller must redeem it. Short by design — it is consumed within the same
     * browser round-trip that issued it.
     */
    public readonly authenticatedExchangeExpiration: Duration = Duration.fromDurationLike({ minutes: 2 }),
    /**
     * Longest `redirectAfter` {@link OidcFactorService.beginAuthorization} accepts, in
     * characters. It is cached with the state record for {@link stateExpiration} on
     * every start, including anonymous ones, so it is bounded to keep one request from
     * parking an arbitrarily large value in the cache. Defaults to 2048.
     */
    public readonly maxRedirectAfterLength: number = DEFAULT_MAX_REDIRECT_AFTER_LENGTH,
  ) {}
}

/**
 * Result of {@link OidcFactorService.stashAuthenticatedExchange} /
 * {@link OidcFactorService.redeemAuthenticatedExchange}.
 *
 * Carries the bare facts a caller needs to mint a session after an OIDC
 * completion: which actor and factor were resolved, and whether the actor
 * was just created during this flow. Intentionally minimal so consumers do
 * not have to re-derive these from the cache.
 */
export interface OidcAuthenticatedExchange {
  /** The actor the completed authorization resolved to. */
  actorId: string;
  /** The OIDC factor satisfied by the completed authorization. */
  factorId: string;
  /** `true` when the actor was created as part of this exchange (typical for `kind: 'new-user'`). */
  isNewUser?: boolean;
}

type StoredAuthenticatedExchange = OidcAuthenticatedExchange & {
  exchangeId: string;
  expiresAt: number;
};

/**
 * Orchestrates OIDC sign-in and account linking flows.
 *
 * Two-step flow that mirrors {@link EmailFactorService}:
 *
 * **Sign in** (the typical flow):
 * 1. Call {@link beginAuthorization} with `intent: 'sign-in'` → redirect the browser to `url`.
 * 2. On the callback route, parse the standard authorization-response payload
 *    (`code`, `state`, optionally `error`/`iss`) and call
 *    {@link completeAuthorization} with `{ params }`.
 *    - `kind: 'signed-in'` — issue a session for `actorId`.
 *    - `kind: 'linked'` — the factor was just auto-linked; issue a session for `actorId`.
 *    - `kind: 'new-user'` — show a sign-up screen, then call {@link createFactorFromAuthorization}.
 *
 * **Link an additional provider** to an already-signed-in actor:
 * 1. Call {@link beginAuthorization} with `intent: 'link'` and the current `actorId`.
 * 2. On the callback, call {@link completeAuthorization} → `kind: 'linked'`.
 *
 * **Step up** an already-signed-in actor through the IdP:
 * 1. Call {@link beginAuthorization} with `intent: 'step-up'`, the current `actorId`, and
 *    `authorizeParams: { max_age: 0 }` (plus `acr_values` if the IdP honours them).
 * 2. On the callback, call {@link completeAuthorization} → `kind: 'stepped-up'`, then judge
 *    `profile.amr` / `profile.acr` / `profile.authTime`.
 */
@Injectable()
export class OidcFactorService {
  constructor(
    private readonly options: OidcFactorServiceOptions,
    private readonly registry: OidcProviderRegistry,
    private readonly repo: OidcFactorRepository,
    private readonly emailLookup: OidcActorEmailLookup,
    private readonly cache: CacheProvider,
    private readonly encryption: EncryptionProvider,
    private readonly logger: Logger,
    private readonly policyService: PolicyService,
    /** Records federated sign-in and account-linking outcomes. Defaulted, so audit is opt-in. */
    private readonly audit: AuditRecorder = new AuditRecorder(),
  ) {}

  private getStateKey(state: string) {
    return `oidc_state_${state}`;
  }

  private getAuthorizationKey(authorizationId: string) {
    return `oidc_authorization_${authorizationId}`;
  }

  private getAuthenticatedExchangeKey(exchangeId: string) {
    return `oidc_exchange_${exchangeId}`;
  }

  /**
   * Build the IdP authorize URL and cache the state record for the round-trip.
   *
   * `authorizeParams` are merged over the provider's configured `authorizeParams` for this
   * request only. When the effective request carries `max_age`, it is stored with the state
   * and {@link completeAuthorization} requires a conforming `auth_time` in the id_token.
   *
   * @throws HTTP 404 when `provider` is not registered.
   * @throws HTTP 400 when `intent` is `link` or `step-up` without `actorId`, when `max_age`
   *   is not a non-negative integer, or when `redirectAfter` is longer than
   *   {@link OidcFactorServiceOptions.maxRedirectAfterLength}.
   */
  async beginAuthorization(args: {
    provider: string;
    intent: OidcAuthorizationIntent;
    actorId?: string;
    redirectAfter?: string;
    authorizeParams?: OidcAuthorizeParams;
  }): Promise<{ url: URL; state: string; expiresAt: DateTime }> {
    if ((args.intent === 'link' || args.intent === 'step-up') && !args.actorId) {
      throw httpError(400).withDetails({ actorId: `required when intent is ${args.intent}` });
    }

    // Checked before any IdP work, so an oversized value costs nothing.
    const maxRedirectAfterLength = this.options.maxRedirectAfterLength ?? DEFAULT_MAX_REDIRECT_AFTER_LENGTH;
    if (args.redirectAfter !== undefined && args.redirectAfter.length > maxRedirectAfterLength) {
      throw httpError(400).withDetails({ redirectAfter: `must be at most ${maxRedirectAfterLength} characters` });
    }

    const config = await this.registry.getConfig(args.provider);
    const oidcConfig = await this.registry.getConfiguration(args.provider);

    const state = openidClient.randomState();
    const nonce = openidClient.randomNonce();
    const codeVerifier = openidClient.randomPKCECodeVerifier();
    const codeChallenge = await openidClient.calculatePKCECodeChallenge(codeVerifier);

    const scopes = config.scopes.length > 0 ? config.scopes : ['openid', 'profile', 'email'];

    const requestParams: Record<string, string> = {};
    for (const key of AUTHORIZE_PARAM_KEYS) {
      const value = args.authorizeParams?.[key];
      if (value !== undefined) requestParams[key] = String(value);
    }
    const extraParams = { ...(config.authorizeParams ?? {}), ...requestParams };

    let maxAge: number | undefined;
    if (extraParams.max_age !== undefined) {
      maxAge = Number(extraParams.max_age);
      if (!Number.isInteger(maxAge) || maxAge < 0) {
        throw httpError(400).withDetails({ max_age: 'must be a non-negative integer' });
      }
    }

    const url = openidClient.buildAuthorizationUrl(oidcConfig, {
      redirect_uri: config.redirectUri.toString(),
      scope: scopes.join(' '),
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      ...extraParams,
    });

    const issuedAt = DateTime.utc();
    const expiresAt = issuedAt.plus(this.options.stateExpiration);

    const stored: StoredAuthorizationState = {
      provider: args.provider,
      state,
      nonce,
      codeVerifier,
      intent: args.intent,
      actorId: args.actorId,
      redirectAfter: args.redirectAfter,
      ...(maxAge === undefined ? {} : { maxAge }),
      issuedAt: issuedAt.toUnixInteger(),
      expiresAt: expiresAt.toUnixInteger(),
    };

    await this.cache.set(this.getStateKey(state), JSON.stringify(stored), this.options.stateExpiration);

    await this.audit.record({
      type: 'oidc.authorization.begun',
      category: 'login',
      outcome: 'success',
      data: { provider: args.provider },
    });

    return { url, state, expiresAt };
  }

  /**
   * Exchange the authorization code, validate the id_token, fetch userinfo, and
   * resolve to a factor (or a pending-authorization handle for new users).
   *
   * `params` is the standardized OIDC authorization-response payload
   * (RFC 6749 §4.1.2 + RFC 9207 `iss`). Callers parse it from the callback
   * `query`, form body (`response_mode=form_post`), or fragment — e.g.
   * `Object.fromEntries(ctx.query)` — and pass it through.
   *
   * The id_token is fully validated by openid-client: signature against the
   * provider's JWKS, `iss`, `aud`, `exp`, and the `nonce` we cached in
   * {@link beginAuthorization}. PKCE `code_verifier` is also bound to the
   * request. When `params.iss` is set, it is asserted against the discovered
   * issuer per RFC 9207 to close the mix-up attack. When the flow asked for
   * `max_age`, openid-client also requires `auth_time` and rejects one older
   * than `max_age` seconds.
   *
   * A `step-up` flow only checks that `(provider, subject)` is a factor of the
   * stepping-up actor and answers `stepped-up`; it never links, creates, or
   * updates a factor, and never stages a new user.
   *
   * @throws HTTP 400 when the IdP returned an `error`, `state` is missing,
   *   `id_token` claims are missing, or the supplied `iss` does not match.
   * @throws HTTP 401 (`WWW-Authenticate: Bearer error="invalid_factor"`) when the identity's factor is deactivated.
   * @throws HTTP 403 when the registered `'auth.factor.oidc.profile.allowed'` policy denies the profile,
   *   or when a `step-up` identity is not a factor of the stepping-up actor.
   * @throws HTTP 404 when the state record has expired or does not exist.
   * @throws HTTP 409 when a `link` intent's `(provider, subject)` already belongs to another actor.
   */
  async completeAuthorization(args: { params: AuthorizationCallbackParams }): Promise<OidcAuthorizationResult> {
    const { params } = args;

    if (params.error) {
      await this.auditAuthorizationFailed('provider_error');
      throw httpError(400).withDetails({
        error: params.error,
        ...(params.error_description ? { error_description: params.error_description } : {}),
        ...(params.error_uri ? { error_uri: params.error_uri } : {}),
      });
    }

    if (!params.state) {
      await this.auditAuthorizationFailed('state_invalid');
      throw httpError(400).withDetails({ state: 'missing from callback' });
    }

    const stored = await this.takeState(params.state);
    if (!stored) {
      await this.auditAuthorizationFailed('state_invalid');
      throw httpError(404).withDetails({ state: 'not found or expired' });
    }

    const oidcConfig = await this.registry.getConfiguration(stored.provider);
    const providerConfig = await this.registry.getConfig(stored.provider);

    if (params.iss !== undefined) {
      const expectedIssuer = oidcConfig.serverMetadata().issuer;
      if (params.iss !== expectedIssuer) {
        // RFC 9207 mix-up detection: an attacker splicing one provider's response
        // onto another provider's flow, not a configuration slip.
        await this.auditAuthorizationFailed('issuer_mismatch', stored.provider);
        throw httpError(400).withDetails({ iss: 'does not match configured issuer' });
      }
    }

    const callbackUrl = new URL(providerConfig.redirectUri.toString());
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) callbackUrl.searchParams.set(key, value);
    }

    const tokens = await openidClient.authorizationCodeGrant(oidcConfig, callbackUrl, {
      expectedState: stored.state,
      expectedNonce: stored.nonce,
      pkceCodeVerifier: stored.codeVerifier,
      ...(stored.maxAge === undefined ? {} : { maxAge: stored.maxAge }),
    });

    const idTokenClaims = tokens.claims();
    if (!idTokenClaims) {
      throw httpError(400).withDetails({ id_token: 'missing claims' });
    }
    const subject = idTokenClaims.sub;

    let userinfo: openidClient.UserInfoResponse | undefined;
    try {
      userinfo = await openidClient.fetchUserInfo(oidcConfig, tokens.access_token, subject);
    } catch (error) {
      this.logger.warn('OIDC userinfo fetch failed; continuing with id_token claims only', {
        provider: stored.provider,
        error,
      });
    }

    const profile = this.buildProfile(stored.provider, idTokenClaims, userinfo);

    const policyResult = await this.policyService.check('auth.factor.oidc.profile.allowed', { profile });
    if (!policyResult.allowed) {
      await this.auditAuthorizationFailed('policy_denied', stored.provider, subject);
      throw httpError(403)
        .withDetails({ profile: 'not allowed' })
        .withInternalDetails({ reason: policyResult.reason, details: policyResult.details });
    }

    const refreshToken =
      providerConfig.persistRefreshToken && !(await this.registry.isPublicClient(stored.provider)) ? tokens.refresh_token : undefined;
    const refreshTokenExpiresAt = this.computeRefreshTokenExpiry(tokens);

    const existing = await this.repo.findFactor({ provider: stored.provider, subject });

    // Step-up re-authenticates a known factor of the signed-in actor and changes nothing.
    if (stored.intent === 'step-up') {
      if (!stored.actorId || !existing || existing.actorId !== stored.actorId) {
        await this.audit.record({
          type: 'oidc.step_up.rejected',
          category: 'login',
          outcome: 'failure',
          ...(stored.actorId === undefined ? {} : { actorId: stored.actorId }),
          data: { provider: stored.provider, subject, reason: 'not_linked' },
        });
        throw httpError(403).withDetails({ provider: 'not linked to this account' });
      }
      if (!existing.active) {
        await this.auditAuthorizationFailed('no_active_factor', stored.provider, subject);
        throw unauthorizedError('Bearer error="invalid_factor"');
      }
      await this.audit.record({
        type: 'oidc.stepped_up',
        category: 'login',
        outcome: 'success',
        actorId: existing.actorId,
        data: { provider: stored.provider, subject, factorId: existing.id },
      });
      return {
        kind: 'stepped-up',
        intent: 'step-up',
        actorId: existing.actorId,
        factorId: existing.id,
        profile,
        redirectAfter: stored.redirectAfter,
      };
    }

    // 1. Existing factor for (provider, subject) → signed-in
    if (existing) {
      // A link whose identity already belongs to someone else must not sign the
      // caller in as that someone: refuse before touching the stranger's factor.
      if (stored.intent === 'link' && existing.actorId !== stored.actorId) {
        await this.audit.record({
          type: 'oidc.link.rejected',
          category: 'privilege',
          outcome: 'failure',
          ...(stored.actorId === undefined ? {} : { actorId: stored.actorId }),
          data: { provider: stored.provider, subject, reason: 'subject_taken' },
        });
        throw httpError(409).withDetails({ provider: 'already linked to another account' });
      }
      if (!existing.active) {
        await this.auditAuthorizationFailed('no_active_factor', stored.provider, subject);
        throw unauthorizedError('Bearer error="invalid_factor"');
      }

      if (refreshToken) {
        const { encryptedValue, encryptedDek } = this.encryption.encryptWithNewDek(refreshToken);
        await this.repo.updateRefreshToken(existing.id, {
          encryptedRefreshToken: encryptedValue,
          encryptedRefreshTokenDek: encryptedDek,
          refreshTokenExpiresAt,
        });
      }
      if (profile.email && profile.email !== existing.email) {
        await this.repo.updateEmail(existing.id, profile.email);
      }
      if (profile.picture && profile.picture !== existing.picture) {
        await this.repo.updatePicture(existing.id, profile.picture);
      }
      await this.audit.record({
        type: 'oidc.signed_in',
        category: 'login',
        outcome: 'success',
        actorId: existing.actorId,
        data: { provider: stored.provider, subject, factorId: existing.id },
      });

      return {
        kind: 'signed-in',
        intent: stored.intent,
        actorId: existing.actorId,
        factorId: existing.id,
        profile,
        redirectAfter: stored.redirectAfter,
      };
    }

    // 2. Explicit link to a known actor → create the factor on that actor
    if (stored.intent === 'link') {
      if (!stored.actorId) {
        // beginAuthorization refuses a link without an actor, so this is a corrupt state record.
        await this.auditAuthorizationFailed('state_invalid', stored.provider, subject);
        throw httpError(400).withDetails({ state: 'link intent without an actor' });
      }
      const factor = await this.createFactor(stored.actorId, profile, refreshToken, refreshTokenExpiresAt);
      await this.audit.record({
        type: 'oidc.linked.explicit',
        category: 'privilege',
        outcome: 'success',
        actorId: factor.actorId,
        data: { provider: stored.provider, subject, actorId: factor.actorId },
      });

      return { kind: 'linked', intent: stored.intent, actorId: factor.actorId, factorId: factor.id, profile, redirectAfter: stored.redirectAfter };
    }

    // Whether the address is good enough to join an existing account on: the provider's
    // `trustEmail` hook when it has one, otherwise the IdP's own `email_verified`.
    const emailTrust: FederatedEmailTrust = providerConfig.trustEmail ? 'provider' : 'email_verified';
    const emailTrusted = profile.email
      ? providerConfig.trustEmail
        ? (await providerConfig.trustEmail(profile)) === true
        : profile.emailVerified === true
      : false;

    // 3. Sign-in with a new (provider, subject). Try to auto-link by a trusted email.
    if (profile.email && emailTrusted) {
      const matchedActorId = await this.emailLookup.findActorByEmail(profile.email);
      if (matchedActorId) {
        const factor = await this.createFactor(matchedActorId, profile, refreshToken, refreshTokenExpiresAt);
        // The takeover-adjacent path: anyone who can get an IdP to assert a
        // verified address gains this account. Recorded with provider, subject,
        // and email so the join can be reviewed after the fact.
        await this.audit.record({
          type: 'oidc.linked.auto',
          category: 'privilege',
          outcome: 'success',
          actorId: factor.actorId,
          data: { provider: stored.provider, subject, ...(profile.email === undefined ? {} : { email: profile.email }), emailTrust },
        });

        return { kind: 'linked', intent: stored.intent, actorId: factor.actorId, factorId: factor.id, profile, redirectAfter: stored.redirectAfter };
      }
    }

    // 4. Email matches an existing actor but is not trusted — surface the conflict.
    let emailConflict: { actorId: string; reason: 'unverified-email' } | undefined;
    if (profile.email && !emailTrusted) {
      const matchedActorId = await this.emailLookup.findActorByEmail(profile.email);
      if (matchedActorId) {
        emailConflict = { actorId: matchedActorId, reason: 'unverified-email' };
        await this.audit.record({
          type: 'oidc.link.rejected',
          category: 'privilege',
          outcome: 'failure',
          actorId: matchedActorId,
          data: { provider: stored.provider, subject, reason: 'unverified_email', emailTrust },
        });
      }
    }

    // 5. Genuine new user — cache the verified profile + refresh token for the caller.
    const authorizationId = await this.cachePendingAuthorization({
      provider: stored.provider,
      profile,
      refreshToken,
      refreshTokenExpiresAt: refreshTokenExpiresAt ? refreshTokenExpiresAt.toUnixInteger() : undefined,
      redirectAfter: stored.redirectAfter,
    });

    await this.audit.record({
      type: 'oidc.new_user',
      category: 'login',
      outcome: 'success',
      data: { provider: stored.provider, subject },
    });

    return { kind: 'new-user', intent: stored.intent, authorizationId, profile, emailConflict, redirectAfter: stored.redirectAfter };
  }

  /**
   * Complete the `new-user` branch by attaching the cached profile to a freshly
   * created actor.
   *
   * @throws HTTP 404 when `authorizationId` has expired or does not exist.
   */
  async createFactorFromAuthorization(actorId: string, authorizationId: string): Promise<OidcFactor> {
    const pending = await this.takePendingAuthorization(authorizationId);
    if (!pending) {
      throw httpError(404).withDetails({ authorizationId: 'not found or expired' });
    }

    const refreshTokenExpiresAt = pending.refreshTokenExpiresAt !== undefined ? DateTime.fromSeconds(pending.refreshTokenExpiresAt) : undefined;

    const factor = await this.createFactor(actorId, pending.profile, pending.refreshToken, refreshTokenExpiresAt);
    await this.audit.record({
      type: 'oidc.factor.created',
      category: 'credential',
      outcome: 'success',
      actorId,
      data: { provider: factor.provider, subject: factor.subject, factorId: factor.id },
    });

    return factor;
  }

  /**
   * Refresh the access token for a stored factor. Requires the provider to have
   * `persistRefreshToken: true` and a refresh token to have been captured during
   * a prior consent (e.g. Google requires `access_type=offline` + `prompt=consent`).
   *
   * If the IdP rotates refresh tokens, the new one is re-encrypted and persisted.
   *
   * @throws HTTP 404 when the factor has no persisted refresh token.
   */
  async refreshAccessToken(
    actorId: string,
    factorId: string,
  ): Promise<{
    accessToken: string;
    expiresAt: DateTime | null;
    scope?: string;
    idToken?: string;
  }> {
    const factor = await this.repo.getFactor(actorId, factorId);
    if (!factor.encryptedRefreshToken || !factor.encryptedRefreshTokenDek) {
      throw httpError(404).withDetails({ refreshToken: 'no refresh token persisted for factor' });
    }

    const refreshToken = this.encryption.decryptWithDek(factor.encryptedRefreshToken, factor.encryptedRefreshTokenDek);
    const oidcConfig = await this.registry.getConfiguration(factor.provider);
    const tokens = await openidClient.refreshTokenGrant(oidcConfig, refreshToken);

    if (tokens.refresh_token && tokens.refresh_token !== refreshToken) {
      const { encryptedValue, encryptedDek } = this.encryption.encryptWithNewDek(tokens.refresh_token);
      await this.repo.updateRefreshToken(factor.id, {
        encryptedRefreshToken: encryptedValue,
        encryptedRefreshTokenDek: encryptedDek,
        refreshTokenExpiresAt: this.computeRefreshTokenExpiry(tokens),
      });
    }

    const expiresAt = tokens.expires_in !== undefined ? DateTime.utc().plus({ seconds: tokens.expires_in }) : null;

    return {
      accessToken: tokens.access_token,
      expiresAt,
      scope: tokens.scope,
      idToken: tokens.id_token,
    };
  }

  /**
   * `true` when the pending authorization is still cached and unconsumed.
   */
  async hasPendingAuthorization(authorizationId: string): Promise<boolean> {
    return (await this.lookupPendingAuthorization(authorizationId)) !== undefined;
  }

  /**
   * Stash the post-completion result of an OIDC sign-in so the caller can hand
   * the user a one-time id and pick the flow back up from a follow-up route —
   * typically to gate session minting behind an MFA challenge or a similar
   * step-up. Mirrors {@link MfaChallengeService.redeem} semantics: single-use,
   * short TTL.
   *
   * The expected shape is the bare minimum a caller needs to mint a session
   * downstream — `actorId` and `factorId`, plus an `isNewUser` flag carried
   * over from {@link completeAuthorization}'s `kind` for branch decisions on
   * first sign-in.
   *
   * @returns A one-time `exchangeId` (opaque, 32-byte base64url). Pass it to
   *   {@link redeemAuthenticatedExchange} to consume it.
   */
  async stashAuthenticatedExchange(input: OidcAuthenticatedExchange): Promise<string> {
    const exchangeId = crypto.randomBytes(32).toString('base64url');
    const expiresAt = DateTime.utc().plus(this.options.authenticatedExchangeExpiration).toUnixInteger();
    const stored: StoredAuthenticatedExchange = {
      exchangeId,
      actorId: input.actorId,
      factorId: input.factorId,
      ...(input.isNewUser !== undefined ? { isNewUser: input.isNewUser } : {}),
      expiresAt,
    };
    await this.cache.set(this.getAuthenticatedExchangeKey(exchangeId), JSON.stringify(stored), this.options.authenticatedExchangeExpiration);
    return exchangeId;
  }

  /**
   * Redeem a stash created by {@link stashAuthenticatedExchange}. Single-use:
   * the cache entry is read and deleted atomically, so concurrent redeems of
   * one `exchangeId` succeed at most once. Returns `null` when the
   * `exchangeId` has expired or does not exist.
   */
  async redeemAuthenticatedExchange(exchangeId: string): Promise<OidcAuthenticatedExchange | null> {
    const raw = await this.cache.take(this.getAuthenticatedExchangeKey(exchangeId));
    if (!raw) {
      return null;
    }
    const stored = JSON.parse(raw) as StoredAuthenticatedExchange;
    return {
      actorId: stored.actorId,
      factorId: stored.factorId,
      ...(stored.isNewUser !== undefined ? { isNewUser: stored.isNewUser } : {}),
    };
  }

  private async createFactor(actorId: string, profile: OidcProfile, refreshToken?: string, refreshTokenExpiresAt?: DateTime): Promise<OidcFactor> {
    let encryptedRefreshToken: string | undefined;
    let encryptedRefreshTokenDek: string | undefined;
    if (refreshToken) {
      const { encryptedValue, encryptedDek } = this.encryption.encryptWithNewDek(refreshToken);
      encryptedRefreshToken = encryptedValue;
      encryptedRefreshTokenDek = encryptedDek;
    }

    return this.repo.createFactor(actorId, {
      provider: profile.provider,
      subject: profile.subject,
      email: profile.email,
      picture: profile.picture,
      encryptedRefreshToken,
      encryptedRefreshTokenDek,
      refreshTokenExpiresAt,
    });
  }

  /** Atomically read and consume the state record, so a callback can only redeem it once. */
  private async takeState(state: string): Promise<StoredAuthorizationState | undefined> {
    const raw = await this.cache.take(this.getStateKey(state));
    return raw ? (JSON.parse(raw) as StoredAuthorizationState) : undefined;
  }

  private async lookupPendingAuthorization(authorizationId: string): Promise<StoredPendingAuthorization | undefined> {
    const raw = await this.cache.get(this.getAuthorizationKey(authorizationId));
    return raw ? (JSON.parse(raw) as StoredPendingAuthorization) : undefined;
  }

  /** Atomically read and consume the pending authorization, so it can only create one factor. */
  private async takePendingAuthorization(authorizationId: string): Promise<StoredPendingAuthorization | undefined> {
    const raw = await this.cache.take(this.getAuthorizationKey(authorizationId));
    return raw ? (JSON.parse(raw) as StoredPendingAuthorization) : undefined;
  }

  private async cachePendingAuthorization(args: Omit<StoredPendingAuthorization, 'authorizationId' | 'expiresAt'>): Promise<string> {
    const authorizationId = crypto.randomBytes(32).toString('base64url');
    const expiresAt = DateTime.utc().plus(this.options.pendingAuthorizationExpiration).toUnixInteger();
    const stored: StoredPendingAuthorization = { ...args, authorizationId, expiresAt };
    await this.cache.set(this.getAuthorizationKey(authorizationId), JSON.stringify(stored), this.options.pendingAuthorizationExpiration);
    return authorizationId;
  }

  private buildProfile(provider: string, idTokenClaims: openidClient.IDToken, userinfo: openidClient.UserInfoResponse | undefined): OidcProfile {
    const merged: Record<string, unknown> = { ...idTokenClaims, ...(userinfo ?? {}) };
    const subject = (userinfo?.sub ?? idTokenClaims.sub) as string;
    const email = (merged.email as string | undefined) ?? undefined;
    const emailVerified = typeof merged.email_verified === 'boolean' ? merged.email_verified : undefined;
    const name = (merged.name as string | undefined) ?? undefined;
    const picture = (merged.picture as string | undefined) ?? undefined;
    const amr = Array.isArray(merged.amr) ? merged.amr.filter((value): value is string => typeof value === 'string') : undefined;
    const acr = typeof merged.acr === 'string' ? merged.acr : undefined;
    const authTime = typeof merged.auth_time === 'number' ? DateTime.fromSeconds(merged.auth_time, { zone: 'utc' }) : undefined;
    return {
      provider,
      subject,
      email,
      emailVerified,
      name,
      picture,
      ...(amr === undefined ? {} : { amr }),
      ...(acr === undefined ? {} : { acr }),
      ...(authTime === undefined ? {} : { authTime }),
      rawClaims: merged,
    };
  }

  private computeRefreshTokenExpiry(tokens: openidClient.TokenEndpointResponse): DateTime | undefined {
    const expiresIn = (tokens as unknown as { refresh_token_expires_in?: number }).refresh_token_expires_in;
    if (typeof expiresIn === 'number') {
      return DateTime.utc().plus({ seconds: expiresIn });
    }
    return undefined;
  }

  /** Retrieve an OIDC factor by id, scoped to the owning actor. */
  async getFactor(actorId: string, factorId: string) {
    return await this.repo.getFactor(actorId, factorId);
  }

  /** List OIDC factors for an actor. Pass `active` to filter by activation state. */
  async listFactors(actorId: string, active?: boolean) {
    return await this.repo.listFactors(actorId, active);
  }

  /**
   * Find a factor by its provider-side identity. Lookup is global, not per-actor —
   * `(provider, subject)` is unique system-wide. Returns `undefined` when no match exists.
   */
  async findFactor(provider: string, subject: string) {
    return await this.repo.findFactor({ provider, subject });
  }

  /** Permanently remove an OIDC factor. */
  /** Record a refused authorization. Never carries a token, code, or verifier. */
  private async auditAuthorizationFailed(reason: FederatedFailureReason, provider = 'unknown', subject?: string) {
    await this.audit.record({
      type: 'oidc.authorization.failed',
      category: 'login',
      outcome: 'failure',
      data: { provider, reason, ...(subject === undefined ? {} : { subject }) },
    });
  }

  async deleteFactor(actorId: string, factorId: string) {
    await this.repo.deleteFactor(actorId, factorId);
    await this.audit.record({ type: 'oidc.factor.deleted', category: 'privilege', outcome: 'success', actorId, data: { factorId } });
  }
}
