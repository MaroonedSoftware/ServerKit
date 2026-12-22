import crypto from 'node:crypto';
import { Injectable } from 'injectkit';
import { AuditRecorder } from '../../audit/audit.recorder.js';
import type { FederatedFailureReason } from '../../audit/federated.audit.event.js';
import { DateTime, Duration } from 'luxon';
import { CacheProvider } from '@maroonedsoftware/cache';
import { EncryptionProvider } from '@maroonedsoftware/encryption';
import { httpError, unauthorizedError } from '@maroonedsoftware/errors';
import { Logger } from '@maroonedsoftware/logger';
import { PolicyService } from '@maroonedsoftware/policies';
import { OAuth2Profile, OAuth2ProviderRegistry } from '../../providers/oauth2.provider.js';
import { AuthorizationCallbackParams } from '../authorization.callback.types.js';
import { OAuth2Factor, OAuth2FactorRepository } from './oauth2.factor.repository.js';

/** Default for {@link OAuth2FactorServiceOptions.maxRedirectAfterLength}: ample for an in-app path and query. */
const DEFAULT_MAX_REDIRECT_AFTER_LENGTH = 2048;

/**
 * Result of a successful OAuth 2.0 authorization callback. Same shape as
 * {@link OidcAuthorizationResult} so apps can share callback handling logic.
 *
 * `emailConflict` only fires when the provider returns an email it claims is
 * verified-but-unverified-elsewhere; most OAuth 2.0 providers don't expose
 * verification state, in which case `emailVerified` defaults to `false` and
 * the conflict path is the safer default.
 */
export type OAuth2AuthorizationResult =
  | {
      kind: 'signed-in';
      actorId: string;
      factorId: string;
      profile: OAuth2Profile;
      redirectAfter?: string;
    }
  | {
      kind: 'linked';
      actorId: string;
      factorId: string;
      profile: OAuth2Profile;
      redirectAfter?: string;
    }
  | {
      kind: 'new-user';
      authorizationId: string;
      profile: OAuth2Profile;
      emailConflict?: { actorId: string; reason: 'unverified-email' };
      redirectAfter?: string;
    };

type StoredAuthorizationState = {
  provider: string;
  state: string;
  codeVerifier: string | null;
  intent: 'sign-in' | 'link';
  actorId?: string;
  redirectAfter?: string;
  issuedAt: number;
  expiresAt: number;
};

type StoredPendingAuthorization = {
  authorizationId: string;
  provider: string;
  profile: OAuth2Profile;
  refreshToken?: string;
  refreshTokenExpiresAt?: number;
  redirectAfter?: string;
  expiresAt: number;
};

/**
 * Implemented by the consuming app to bridge OAuth 2.0 sign-in to whatever
 * primary-account lookup it uses. See {@link OidcActorEmailLookup} — same contract,
 * separate type so the two factor services can be wired up independently.
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface OAuth2ActorEmailLookup {
  findActorByEmail(email: string): Promise<string | undefined>;
}

@Injectable()
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export abstract class OAuth2ActorEmailLookup implements OAuth2ActorEmailLookup {}

/** Configuration options for {@link OAuth2FactorService}. */
@Injectable()
export class OAuth2FactorServiceOptions {
  constructor(
    public readonly stateExpiration: Duration = Duration.fromDurationLike({ minutes: 10 }),
    public readonly pendingAuthorizationExpiration: Duration = Duration.fromDurationLike({ minutes: 30 }),
    /**
     * Longest `redirectAfter` {@link OAuth2FactorService.beginAuthorization} accepts, in
     * characters. It is cached with the state record for {@link stateExpiration} on
     * every start, including anonymous ones, so it is bounded to keep one request from
     * parking an arbitrarily large value in the cache. Defaults to 2048.
     */
    public readonly maxRedirectAfterLength: number = DEFAULT_MAX_REDIRECT_AFTER_LENGTH,
  ) {}
}

/**
 * Orchestrates OAuth 2.0 (non-OIDC) sign-in and account linking flows.
 *
 * Mirrors {@link OidcFactorService}'s public surface so apps can swap or layer
 * the two. Differences from OIDC:
 *
 * - No id_token, no nonce — the provider's userinfo endpoint is the source of truth.
 * - PKCE is opt-in per provider (some, like GitHub, don't support it).
 * - Email verification status is provider-specific; default to `false` rather than `undefined`.
 */
@Injectable()
export class OAuth2FactorService {
  constructor(
    private readonly options: OAuth2FactorServiceOptions,
    private readonly registry: OAuth2ProviderRegistry,
    private readonly repo: OAuth2FactorRepository,
    private readonly emailLookup: OAuth2ActorEmailLookup,
    private readonly cache: CacheProvider,
    private readonly encryption: EncryptionProvider,
    private readonly logger: Logger,
    private readonly policyService: PolicyService,
    /** Records federated sign-in and account-linking outcomes. Defaulted, so audit is opt-in. */
    private readonly audit: AuditRecorder = new AuditRecorder(),
  ) {}

  /** Record a refused authorization. Never carries a token, code, or verifier. */
  private async auditAuthorizationFailed(reason: FederatedFailureReason, provider = 'unknown', subject?: string) {
    await this.audit.record({
      type: 'oauth2.authorization.failed',
      category: 'login',
      outcome: 'failure',
      data: { provider, reason, ...(subject === undefined ? {} : { subject }) },
    });
  }

  private getStateKey(state: string) {
    return `oauth2_state_${state}`;
  }

  private getAuthorizationKey(authorizationId: string) {
    return `oauth2_authorization_${authorizationId}`;
  }

  /**
   * Build the provider authorize URL and cache the state record for the round-trip.
   *
   * @throws HTTP 400 when `intent` is `link` without `actorId`, or when `redirectAfter`
   *   is longer than {@link OAuth2FactorServiceOptions.maxRedirectAfterLength}.
   */
  async beginAuthorization(args: {
    provider: string;
    intent: 'sign-in' | 'link';
    actorId?: string;
    redirectAfter?: string;
  }): Promise<{ url: URL; state: string; expiresAt: DateTime }> {
    if (args.intent === 'link' && !args.actorId) {
      throw httpError(400).withDetails({ actorId: 'required when intent is link' });
    }

    // Checked before any provider work, so an oversized value costs nothing.
    const maxRedirectAfterLength = this.options.maxRedirectAfterLength ?? DEFAULT_MAX_REDIRECT_AFTER_LENGTH;
    if (args.redirectAfter !== undefined && args.redirectAfter.length > maxRedirectAfterLength) {
      throw httpError(400).withDetails({ redirectAfter: `must be at most ${maxRedirectAfterLength} characters` });
    }

    const config = this.registry.getConfig(args.provider);
    const state = crypto.randomBytes(32).toString('base64url');
    const codeVerifier = config.usesPKCE ? crypto.randomBytes(32).toString('base64url') : null;

    const url = config.client.createAuthorizationURL(state, codeVerifier, config.scopes);

    const issuedAt = DateTime.utc();
    const expiresAt = issuedAt.plus(this.options.stateExpiration);

    const stored: StoredAuthorizationState = {
      provider: args.provider,
      state,
      codeVerifier,
      intent: args.intent,
      actorId: args.actorId,
      redirectAfter: args.redirectAfter,
      issuedAt: issuedAt.toUnixInteger(),
      expiresAt: expiresAt.toUnixInteger(),
    };

    await this.cache.set(this.getStateKey(state), JSON.stringify(stored), this.options.stateExpiration);

    await this.audit.record({
      type: 'oauth2.authorization.begun',
      category: 'login',
      outcome: 'success',
      data: { provider: args.provider },
    });

    return { url, state, expiresAt };
  }

  /**
   * Exchange the authorization code, fetch the provider profile, and resolve to a factor.
   *
   * `params` is the standardized OAuth 2.0 authorization-response payload
   * (RFC 6749 §4.1.2). Callers parse it from the callback `query`, form body
   * (`response_mode=form_post`), or fragment — e.g.
   * `Object.fromEntries(ctx.query)` — and pass it through.
   *
   * @throws HTTP 400 when the IdP returned an `error`, or when `state` / `code` is missing.
   * @throws HTTP 401 (`WWW-Authenticate: Bearer error="invalid_factor"`) when the identity's factor is deactivated.
   * @throws HTTP 403 when the registered `'auth.factor.oauth2.profile.allowed'` policy denies the profile.
   * @throws HTTP 404 when the state record has expired or `state` doesn't match.
   * @throws HTTP 409 when a `link` intent's identity already belongs to another actor.
   * @throws HTTP 502 when the provider's `fetchProfile` call fails.
   */
  async completeAuthorization(args: { params: AuthorizationCallbackParams }): Promise<OAuth2AuthorizationResult> {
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
    if (!params.code) {
      throw httpError(400).withDetails({ code: 'missing from callback' });
    }

    const stored = await this.takeState(params.state);
    if (!stored) {
      await this.auditAuthorizationFailed('state_invalid');
      throw httpError(404).withDetails({ state: 'not found or expired' });
    }

    const config = this.registry.getConfig(stored.provider);
    const tokens = await config.client.validateAuthorizationCode(params.code, stored.codeVerifier);

    let rawProfile: Omit<OAuth2Profile, 'provider'>;
    try {
      rawProfile = await config.fetchProfile(tokens.accessToken);
    } catch (error) {
      this.logger.error('OAuth2 profile fetch failed', { provider: stored.provider, error });
      throw httpError(502)
        .withDetails({ provider: 'profile fetch failed' })
        .withCause(error as Error);
    }

    const profile: OAuth2Profile = { ...rawProfile, provider: stored.provider };

    const policyResult = await this.policyService.check('auth.factor.oauth2.profile.allowed', { profile });
    if (!policyResult.allowed) {
      await this.auditAuthorizationFailed('policy_denied', stored.provider, profile.subject);
      throw httpError(403)
        .withDetails({ profile: 'not allowed' })
        .withInternalDetails({ reason: policyResult.reason, details: policyResult.details });
    }

    const refreshToken = config.persistRefreshToken && config.client.refreshAccessToken ? tokens.refreshToken : undefined;
    const refreshTokenExpiresAt = tokens.expiresAt;

    // 1. Existing factor for (provider, subject) → signed-in
    const existing = await this.repo.findFactor({ provider: stored.provider, subject: profile.subject });
    if (existing) {
      // A link whose identity already belongs to someone else must not sign the
      // caller in as that someone: refuse before touching the stranger's factor.
      if (stored.intent === 'link' && existing.actorId !== stored.actorId) {
        await this.audit.record({
          type: 'oauth2.link.rejected',
          category: 'privilege',
          outcome: 'failure',
          ...(stored.actorId === undefined ? {} : { actorId: stored.actorId }),
          data: { provider: stored.provider, subject: profile.subject, reason: 'subject_taken' },
        });
        throw httpError(409).withDetails({ provider: 'already linked to another account' });
      }
      if (!existing.active) {
        await this.auditAuthorizationFailed('no_active_factor', stored.provider, profile.subject);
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
        await this.repo.updatePicture?.(existing.id, profile.picture);
      }
      await this.audit.record({
        type: 'oauth2.signed_in',
        category: 'login',
        outcome: 'success',
        actorId: existing.actorId,
        data: { provider: stored.provider, subject: profile.subject, factorId: existing.id },
      });

      return {
        kind: 'signed-in',
        actorId: existing.actorId,
        factorId: existing.id,
        profile,
        redirectAfter: stored.redirectAfter,
      };
    }

    // 2. Explicit link
    if (stored.intent === 'link') {
      const factor = await this.createFactor(stored.actorId!, profile, refreshToken, refreshTokenExpiresAt);
      await this.audit.record({
        type: 'oauth2.linked.explicit',
        category: 'privilege',
        outcome: 'success',
        actorId: factor.actorId,
        data: { provider: stored.provider, subject: profile.subject, actorId: factor.actorId },
      });

      return { kind: 'linked', actorId: factor.actorId, factorId: factor.id, profile, redirectAfter: stored.redirectAfter };
    }

    // 3. Auto-link by verified email
    if (profile.email && profile.emailVerified === true) {
      const matchedActorId = await this.emailLookup.findActorByEmail(profile.email);
      if (matchedActorId) {
        const factor = await this.createFactor(matchedActorId, profile, refreshToken, refreshTokenExpiresAt);
        // The takeover-adjacent path, and worse here than for OIDC: a plain
        // OAuth 2.0 provider's "verified" claim is whatever its userinfo endpoint
        // says, with no id_token to bind it.
        await this.audit.record({
          type: 'oauth2.linked.auto',
          category: 'privilege',
          outcome: 'success',
          actorId: factor.actorId,
          data: { provider: stored.provider, subject: profile.subject, ...(profile.email === undefined ? {} : { email: profile.email }) },
        });

        return { kind: 'linked', actorId: factor.actorId, factorId: factor.id, profile, redirectAfter: stored.redirectAfter };
      }
    }

    // 4. Email matches but unverified — surface conflict
    let emailConflict: { actorId: string; reason: 'unverified-email' } | undefined;
    if (profile.email && profile.emailVerified !== true) {
      const matchedActorId = await this.emailLookup.findActorByEmail(profile.email);
      if (matchedActorId) {
        emailConflict = { actorId: matchedActorId, reason: 'unverified-email' };
      }
    }

    // 5. Genuine new user
    const authorizationId = await this.cachePendingAuthorization({
      provider: stored.provider,
      profile,
      refreshToken,
      refreshTokenExpiresAt: refreshTokenExpiresAt ? refreshTokenExpiresAt.toUnixInteger() : undefined,
      redirectAfter: stored.redirectAfter,
    });

    await this.audit.record({
      type: 'oauth2.new_user',
      category: 'login',
      outcome: 'success',
      data: { provider: stored.provider, subject: profile.subject },
    });

    return { kind: 'new-user', authorizationId, profile, emailConflict, redirectAfter: stored.redirectAfter };
  }

  /**
   * Complete the `new-user` branch by attaching the cached profile to a freshly
   * created actor.
   */
  async createFactorFromAuthorization(actorId: string, authorizationId: string): Promise<OAuth2Factor> {
    const pending = await this.takePendingAuthorization(authorizationId);
    if (!pending) {
      throw httpError(404).withDetails({ authorizationId: 'not found or expired' });
    }

    const refreshTokenExpiresAt = pending.refreshTokenExpiresAt !== undefined ? DateTime.fromSeconds(pending.refreshTokenExpiresAt) : undefined;

    const factor = await this.createFactor(actorId, pending.profile, pending.refreshToken, refreshTokenExpiresAt);
    await this.audit.record({
      type: 'oauth2.factor.created',
      category: 'credential',
      outcome: 'success',
      actorId,
      data: { provider: factor.provider, subject: factor.subject, factorId: factor.id },
    });

    return factor;
  }

  /**
   * Refresh the access token using the persisted refresh token. Requires the
   * adapter to implement `refreshAccessToken` and `persistRefreshToken: true`
   * on the provider config.
   */
  async refreshAccessToken(
    actorId: string,
    factorId: string,
  ): Promise<{
    accessToken: string;
    expiresAt?: DateTime;
    scopes?: string[];
    idToken?: string;
  }> {
    const factor = await this.repo.getFactor(actorId, factorId);
    if (!factor.encryptedRefreshToken || !factor.encryptedRefreshTokenDek) {
      throw httpError(404).withDetails({ refreshToken: 'no refresh token persisted for factor' });
    }

    const config = this.registry.getConfig(factor.provider);
    if (!config.client.refreshAccessToken) {
      throw httpError(400).withDetails({ provider: 'adapter does not support refresh' });
    }

    const refreshToken = this.encryption.decryptWithDek(factor.encryptedRefreshToken, factor.encryptedRefreshTokenDek);
    const tokens = await config.client.refreshAccessToken(refreshToken);

    if (tokens.refreshToken && tokens.refreshToken !== refreshToken) {
      const { encryptedValue, encryptedDek } = this.encryption.encryptWithNewDek(tokens.refreshToken);
      await this.repo.updateRefreshToken(factor.id, {
        encryptedRefreshToken: encryptedValue,
        encryptedRefreshTokenDek: encryptedDek,
        refreshTokenExpiresAt: tokens.expiresAt,
      });
    }

    return {
      accessToken: tokens.accessToken,
      expiresAt: tokens.expiresAt,
      scopes: tokens.scopes,
      idToken: tokens.idToken,
    };
  }

  async hasPendingAuthorization(authorizationId: string): Promise<boolean> {
    return (await this.lookupPendingAuthorization(authorizationId)) !== undefined;
  }

  private async createFactor(
    actorId: string,
    profile: OAuth2Profile,
    refreshToken?: string,
    refreshTokenExpiresAt?: DateTime,
  ): Promise<OAuth2Factor> {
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

  /** Retrieve an OAuth 2.0 factor by id, scoped to the owning actor. */
  async getFactor(actorId: string, factorId: string) {
    return await this.repo.getFactor(actorId, factorId);
  }

  /** List OAuth 2.0 factors for an actor. Pass `active` to filter by activation state. */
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

  /** Permanently remove an OAuth 2.0 factor. */
  async deleteFactor(actorId: string, factorId: string) {
    await this.repo.deleteFactor(actorId, factorId);
    await this.audit.record({ type: 'oauth2.factor.deleted', category: 'privilege', outcome: 'success', actorId, data: { factorId } });
  }
}
