# AGENTS.md — @maroonedsoftware/authentication

Machine-oriented guide for AI agents. Human prose and long-form examples live in [README.md](./README.md).
Repo-wide conventions live in the [root AGENTS.md](../../AGENTS.md).

## Purpose

Authentication primitives, not an auth server. Six things:

1. **Scheme dispatch** — `AuthenticationSchemeHandler` parses `Authorization`, looks up a handler by
   scheme, and returns an `AuthenticationSession`. Bearer (multi-issuer JWT) and Basic ship built in.
2. **Sessions** — `AuthenticationSessionService` owns server-side sessions in a `CacheProvider`.
   A JWT is a short-lived signed _reference_ to a session; revoke the session and every token dies.
   Includes refresh-token rotation with family-based theft detection.
3. **Factors** — password, email (OTP / magic link), phone (OTP), authenticator (TOTP/HOTP),
   FIDO2/WebAuthn, OIDC, OAuth2, and single-use recovery codes. Each is a service plus an abstract
   repository you implement over your datastore.
4. **Providers** — Argon2id hashing, zxcvbn + HaveIBeenPwned strength checks, JWT, OTP, PKCE, OIDC
   and OAuth2 client registries.
5. **Policies** — eleven `@maroonedsoftware/policies` rules covering factor eligibility, MFA
   required/satisfied, recency, and assurance level.
6. **Orchestrators** — `MfaOrchestrator` and `RecoveryOrchestrator`, pure state machines over the
   factor services.

The orchestrators and services return **structured data**. They do not mint HTTP responses, do not
deliver OTP codes, and do not decide your wire contract. That is deliberate: you own the routes.

## Install

```bash
pnpm add @maroonedsoftware/authentication
```

Everything is a hard dependency — there are no optional peers. Internal: `cache`, `encryption`,
`errors`, `logger`, `policies`, `utilities`. External: `@node-rs/argon2`, `@zxcvbn-ts/*`,
`deepmerge-ts`, `fido2-lib`, `injectkit`, `jsonwebtoken`, `luxon`, `openid-client`, `qrcode`,
`rate-limiter-flexible`.

## Position in the graph

- **Depends on:** `cache`, `encryption`, `errors`, `logger`, `policies`, `utilities`.
- **Depended on by:** `koa` (`authenticationMiddleware`, `requirePolicy`, `ServerKitContext.authenticationSession`),
  `fastify` (`authenticationPlugin`, `requirePolicy`), `mcp` (`McpAuthenticationHandler`), `saml` (factor
  repository shape, audit events), `scim` (bearer-scope guard).
- **Subpath exports:** none. The package has no `exports` map at all — everything ships from the
  root barrel, which is large.

## API surface

This is the biggest package in the repo (~8.4k LOC, 60 files). The tables below cover every export
by area; type aliases for provider-specific payload shapes are grouped rather than enumerated.

### Session model (`src/types.ts`)

| Export                         | Kind      | Shape                                                                                                            | Notes                                                                                                           |
| ------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `AuthenticationSession`        | interface | `{ sessionToken, subject, issuedAt, expiresAt, lastAccessedAt, factors, claims, familyId?, device?, audience? }` | All timestamps are Luxon `DateTime`. `audience` is fixed at creation and carried across rotation.               |
| `AuthenticationSessionFactor`  | interface | `{ issuedAt, authenticatedAt, method, methodId, kind }`                                                          | `authenticatedAt` is what recency policies read.                                                                |
| `SessionDevice`                | interface | `{ ipAddress?, userAgent?, label? }`                                                                             | Optional `device` on the session. Where it **began**, not where last used.                                      |
| `CreateOrUpdateSessionOptions` | type      | `{ rotate?: boolean }`                                                                                           | Last argument to `createOrUpdateSession`. `rotate` rotates an existing session instead of updating it in place. |
| `AuthenticationFactorKind`     | type      | `'knowledge' \| 'possession' \| 'biometric'`                                                                     | Classic MFA taxonomy.                                                                                           |
| `AuthenticationFactorMethod`   | type      | `'phone' \| 'password' \| 'authenticator' \| 'email' \| 'fido' \| 'oidc' \| 'apikey'`                            | **Note: no `'oauth2'`.** See Gotchas. `'apikey'` is a machine credential, not an enrolled factor.               |
| `invalidAuthenticationSession` | constant  | Sentinel with empty strings and `DateTime.invalid('invalid')` fields                                             | Compare by **identity**; that is what `requirePolicy` does.                                                     |
| `SessionRevocationReason`      | type      | `'logout' \| 'rotate' \| 'theft' \| 'expiry' \| 'recovery' \| 'credential_change'`                               | —                                                                                                               |
| `AuthenticationToken`          | type      | `{ accessToken, tokenType, expiresIn, … }`                                                                       | OAuth 2.0-shaped response.                                                                                      |

### Scheme dispatch

| Export                         | Kind           | Shape                                                                   | Notes                                                                    |
| ------------------------------ | -------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `AuthorizationScheme`          | type           | `'bearer' \| 'basic' \| string`                                         | Open for custom schemes.                                                 |
| `AuthenticationHandler`        | interface      | `authenticate(scheme, value): Promise<AuthenticationSession>`           | —                                                                        |
| `AuthenticationHandlerMap`     | class          | `@Injectable() extends Map<AuthorizationScheme, AuthenticationHandler>` | Keys must be **lowercase** — see Gotchas.                                |
| `AuthenticationSchemeHandler`  | class          | `@Injectable()`. `handle(authorizationHeader?)`                         | Splits on the **first** space only, so `Digest a="x", b="y"` survives.   |
| `ChainedAuthenticationHandler` | class          | `@Injectable() implements AuthenticationHandler`                        | Tries an `AuthenticationHandlerChain` in order; first non-sentinel wins. |
| `AuthenticationHandlerChain`   | class          | `@Injectable() extends Array<AuthenticationHandler>`                    | Register with `useArray(…).push(…)`; registration order is try order.    |
| `JwtAuthenticationHandler`     | class          | `implements AuthenticationHandler`                                      | Bearer.                                                                  |
| `JwtAuthenticationIssuer`      | abstract class | Per-issuer JWT validation                                               | —                                                                        |
| `JwtAuthenticationIssuerMap`   | class          | `extends Map<string, JwtAuthenticationIssuer>`                          | Multi-issuer bearer support.                                             |
| `BasicAuthenticationHandler`   | class          | `implements AuthenticationHandler`                                      | —                                                                        |
| `BasicAuthenticationIssuer`    | abstract class | —                                                                       | —                                                                        |
| `ApiKeyAuthenticationHandler`  | class          | `implements AuthenticationHandler`                                      | Put it **first** in a chain: declines on prefix with no I/O.             |

### Sessions

| Export                                                         | Kind   | Shape                                                                                                                                                                         | Notes                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AuthenticationSessionServiceOptions`                          | class  | `(issuer, audience, expiresIn: Duration, refreshExpiresIn = 30 days, refreshReuseGrace?: Duration, accessTokenExpiresIn?: Duration, accessTokenContent?: AccessTokenContent)` | A class so it is an InjectKit token. `refreshReuseGrace` is unset by default (every reuse revokes). `accessTokenExpiresIn` sets the access JWT's lifetime apart from the session's; unset, it is `expiresIn`.                                                                           |
| `AuthenticationSessionService`                                 | class  | `@Injectable()`                                                                                                                                                               | Backed by a `CacheProvider`.                                                                                                                                                                                                                                                            |
| `#createSession` / `#updateSession` / `#createOrUpdateSession` | method | `createSession(subject, claims, factors, expiration?, device?, audience?)`; `createOrUpdateSession(token, subject, claims, factor, expiration?, device?, options?)`           | `audience` binds every token from the session to one resource. `createOrUpdateSession` updates in place unless `options.rotate`.                                                                                                                                                        |
| `#getSession` / `#getSessionsForSubject`                       | method | —                                                                                                                                                                             | Read paths; `#revokeAllForSubject` does the revoking.                                                                                                                                                                                                                                   |
| `#revokeAllForSubject`                                         | method | `(subject: string, reason?: SessionRevocationReason, options?: { exceptSessionToken?: string }) => Promise<number>`                                                           | Revokes every session for a subject; returns the count. Reads the per-subject index (Gotchas).                                                                                                                                                                                          |
| `#lookupSessionFromJwt`                                        | method | `(jwt, ignoreJwtExpiration?, expectedAudience?)`                                                                                                                              | `aud` must match `expectedAudience`, else the configured audience. Refuses refresh tokens.                                                                                                                                                                                              |
| `#deleteSession`                                               | method | `(sessionToken, reason: SessionRevocationReason = 'logout')`                                                                                                                  | —                                                                                                                                                                                                                                                                                       |
| `#issueTokenForSession`                                        | method | `(sessionToken, accessTokenExpiresIn?: Duration) => Promise<AuthenticationToken>`                                                                                             | The lifetime overrides the access token's for this one call, for a holder that never refreshes.                                                                                                                                                                                         |
| `#rotateSession`                                               | method | `(sessionToken, claimOverrides?, expiration?, device?, factor?)`                                                                                                              | For privilege changes. Carries `familyId` forward and links the new session as the old one's successor; concurrent rotations of one session succeed once. Keeps the old session's `expiresAt` unless `expiration` is passed. `factor` is recorded on the new session in the same write. |
| `#refreshSession`                                              | method | `(refreshToken, expectedAudience?, guard?) => Promise<AuthenticationToken>`                                                                                                   | Rotation with replay detection. `guard` runs after the `jti` is claimed. Inside `refreshReuseGrace` a reuse gets the first exchange's pair back.                                                                                                                                        |
| `#revokeByRefreshToken`                                        | method | `(refreshToken, expectedAudience?) => Promise<{ subject; sessionToken; count } \| undefined>`                                                                                 | Logout without a live access token. Verifies like `refreshSession` without claiming the `jti`, revokes the family with reason `'logout'`, only for the token's `sub`. Never throws; `undefined` when nothing was revoked.                                                               |

### Factors

Every factor follows the same shape: a `<Name>FactorService` (+ usually a `<Name>FactorServiceOptions`
class) and an abstract `<Name>FactorRepository` you implement.

| Factor          | Service                      | Repository                      | Notes                                                                                                                                                                                                                                                                                                                                                                  |
| --------------- | ---------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password        | `PasswordFactorService`      | `PasswordFactorRepository`      | Types: `PasswordFactor`, `PasswordValue`.                                                                                                                                                                                                                                                                                                                              |
| Email           | `EmailFactorService`         | `EmailFactorRepository`         | OTP and magic link, one pending challenge slot each. Type: `EmailFactor`.                                                                                                                                                                                                                                                                                              |
| Phone           | `PhoneFactorService`         | `PhoneFactorRepository`         | OTP. Type: `PhoneFactor`.                                                                                                                                                                                                                                                                                                                                              |
| Authenticator   | `AuthenticatorFactorService` | `AuthenticatorFactorRepository` | TOTP/HOTP. Types: `AuthenticatorFactor`, `AuthenticatorFactorOptions`. The repository must implement `updateFactorCounter`.                                                                                                                                                                                                                                            |
| FIDO / WebAuthn | `FidoFactorService`          | `FidoFactorRepository`          | Types: `FidoFactor`, `FidoFactorOptions`, `PublicKeyCredential`, `PublicKeyCredentialWithAttestation`, `PublicKeyCredentialWithAssertion`, `PublicKeyCredentialDescriptor`, `AuthenticatorAttestationResponse`, `AuthenticatorAssertionResponse`, `SimpleClientExtensionResults`, `AuthenticatorTransport`, `RegisterFidoFactorOptions`, `AuthorizeFidoFactorOptions`. |
| OIDC            | `OidcFactorService`          | `OidcFactorRepository`          | Plus `OidcFactor`, `OidcFactorValue`, `OidcFactorLookup`, `OidcActorEmailLookup`, `OidcProfile`, `OidcAuthorizationResult`, `OidcAuthorizationIntent`, `OidcAuthorizeParams`, `OidcAuthenticatedExchange`.                                                                                                                                                             |
| OAuth2          | `OAuth2FactorService`        | `OAuth2FactorRepository`        | Plus `OAuth2Factor`, `OAuth2FactorValue`, `OAuth2FactorLookup`, `OAuth2ActorEmailLookup`, `OAuth2Profile`, `OAuth2Tokens`, `OAuth2AuthorizationResult`.                                                                                                                                                                                                                |
| Recovery codes  | `RecoveryFactorService`      | `RecoveryCodeFactorRepository`  | Single-use. Types: `RecoveryCodeFactor`, `RecoveryCodeValue`.                                                                                                                                                                                                                                                                                                          |

| Export                                                                                                                                                                                                              | Kind      | Shape                                                                                     | Notes                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `Factor`                                                                                                                                                                                                            | interface | `{ id, actorId, active }`                                                                 | The base every factor extends.                                                                   |
| `FactorRepository<TFactor, CreateValue, LookupValue>`                                                                                                                                                               | interface | `createFactor`, `listFactors`, `lookupFactor`, `findFactor?`, `getFactor`, `deleteFactor` | `findFactor` is **optional** — see Gotchas.                                                      |
| `AuthorizationCallbackParams`                                                                                                                                                                                       | type      | OAuth/OIDC callback query shape                                                           | —                                                                                                |
| `AuthenticatorFactorServiceOptions`, `EmailFactorServiceOptions`, `FidoFactorServiceOptions`, `PhoneFactorServiceOptions`, `OidcFactorServiceOptions`, `OAuth2FactorServiceOptions`, `RecoveryFactorServiceOptions` | classes   | Constructor-parameter options for each service                                            | Password has none. Only `AuthenticatorFactorServiceOptions` has a required parameter (`issuer`). |

### Providers

| Export                                                    | Kind                   | Notes                                                                                                                                                                                                      |
| --------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PasswordHashProvider`                                    | abstract class         | The DI token.                                                                                                                                                                                              |
| `Argon2idPasswordHashProvider`                            | class                  | Uses `ARGON2ID_DEFAULTS` from `@maroonedsoftware/encryption`. Result type `PasswordHashResult`.                                                                                                            |
| `PasswordStrengthProvider`                                | class                  | zxcvbn-ts (English dictionary + adjacency graphs) **plus a live HaveIBeenPwned check**. Score 0–4; `ensureStrength` requires ≥ 3.                                                                          |
| `JwtProvider`                                             | class                  | —                                                                                                                                                                                                          |
| `OtpProvider`                                             | class                  | `validate` returns a boolean; `validateWithCounter` returns the matching step. Types: `OtpType`, `OtpOptions`, `TotpOptions`, `HotpOptions`, `OtpUrlOptions`, `OtpValidationOptions`, `defaultOtpOptions`. |
| `OtpProviderMock`                                         | class                  | `extends OtpProvider`. Tests only.                                                                                                                                                                         |
| `PkceProvider`                                            | class                  | Consume with `takeVerifier` / `takeChallenge` (atomic); `get*` then `delete*` races under concurrency.                                                                                                     |
| `OidcProviderRegistry`                                    | class                  | Async throughout: `getConfig`, `isPublicClient`, `listProviders`, `getConfiguration`. Consults the source on every lookup.                                                                                 |
| `OidcProviderSource` / `OidcProviderRegistryConfig`       | abstract class / class | The DI token and its static implementation. Types: `OidcProviderConfig` (incl. `trustEmail`), `FederatedEmailTrust`.                                                                                       |
| `OAuth2ProviderRegistry` / `OAuth2ProviderRegistryConfig` | class                  | Types: `OAuth2ProviderConfig`, `OAuth2ProviderClient`.                                                                                                                                                     |
| `HtmlRedirectProvider`                                    | class                  | —                                                                                                                                                                                                          |

### Policies

| Policy name                             | Class                              | Context type                              |
| --------------------------------------- | ---------------------------------- | ----------------------------------------- |
| `auth.factor.email.allowed`             | `EmailAllowedPolicy`               | `EmailAllowedPolicyContext`               |
| `auth.factor.phone.allowed`             | `PhoneAllowedPolicy`               | `PhoneAllowedPolicyContext`               |
| `auth.factor.password.allowed`          | `PasswordAllowedPolicy`            | `PasswordAllowedPolicyContext`            |
| `auth.factor.oidc.profile.allowed`      | `OidcProfileAllowedPolicy`         | `OidcProfileAllowedPolicyContext`         |
| `auth.factor.oauth2.profile.allowed`    | `OAuth2ProfileAllowedPolicy`       | `OAuth2ProfileAllowedPolicyContext`       |
| `auth.session.mfa.required`             | `DefaultMfaRequiredPolicy`         | `AuthMfaRequiredPolicyContext`            |
| `auth.session.mfa.satisfied`            | `DefaultMfaSatisfiedPolicy`        | `AuthMfaSatisfiedPolicyContext`           |
| `auth.session.recent.factor`            | `DefaultRecentFactorPolicy`        | `AuthRecentFactorPolicyContext`           |
| `auth.session.assurance.level`          | `DefaultAssuranceLevelPolicy`      | `AuthAssuranceLevelPolicyContext`         |
| `auth.recovery.allowed`                 | `RecoveryAllowedPolicy`            | `RecoveryAllowedPolicyContext`            |
| `auth.support.verification.allowed`     | `SupportVerificationAllowedPolicy` | `SupportVerificationAllowedPolicyContext` |
| `auth.api.key.allowed`                  | `ApiKeyAllowedPolicy`              | `ApiKeyAllowedPolicyContext`              |
| `auth.session.api.key`                  | `ApiKeySessionPolicy`              | `ApiKeySessionPolicyContext`              |
| `auth.session.mfa.satisfied.or.api.key` | `MfaSatisfiedOrApiKeyPolicy`       | `AuthMfaSatisfiedPolicyContext`           |
| `auth.session.scope`                    | `SessionScopePolicy`               | `SessionScopePolicyContext`               |

| Export                         | Kind     | Shape                                                    | Notes                                                           |
| ------------------------------ | -------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| `AuthenticationPolicyNames`    | type     | Union of the fifteen names above                         | —                                                               |
| `AuthenticationPolicyMappings` | constant | `Record<AuthenticationPolicyNames, Constructor<Policy>>` | Spread into your `PolicyRegistryMap`.                           |
| `AuthenticationPolicyContexts` | type     | `Record<AuthenticationPolicyNames, …Context>`            | Intersect with your own `Policies` map for `BasePolicyService`. |
| `MFA_SATISFIED_POLICY`         | constant | `'auth.session.mfa.satisfied'`                           | One of the four names exported as a constant; see below.        |
| `EmailAllowedPolicyOptions`    | class    | `new (emailDomainDenyList: string[] = [])`               | Options for `EmailAllowedPolicy`.                               |
| `AuthMfaRequiredPolicyFactor`  | type     | `MfaEligibleFactor`                                      | —                                                               |
| `AuthAssuranceLevel`           | type     | `'aal1' \| 'aal2'`                                       | —                                                               |
| `API_KEY_WILDCARD_SCOPE`       | constant | `'*'`                                                    | The scope value that satisfies every scope check.               |

`auth.session.mfa.satisfied` is the default `requirePolicy()` gate in `@maroonedsoftware/koa` and
`@maroonedsoftware/fastify`. Four of the fifteen names are exported as constants:
`MFA_SATISFIED_POLICY`, `API_KEY_SESSION_POLICY`, `MFA_SATISFIED_OR_API_KEY_POLICY`, and
`SESSION_SCOPE_POLICY`. Reference `MFA_SATISFIED_POLICY` rather than the literal wherever code mirrors
that HTTP default off the route path (a `@maroonedsoftware/mcp` tool passing it to `requireMcpPolicy`,
say), so the two cannot drift. The other eleven are spelled as literals.

### Orchestrators

| Export                                                                                                                      | Kind              | Shape                                                                                                                                                                                                                                                                                                                                                                                                      | Notes                                 |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `MfaOrchestrator`                                                                                                           | class             | `issueOrChallenge`, `issueFactorChallenge`, `completeMfa`                                                                                                                                                                                                                                                                                                                                                  | Consults `auth.session.mfa.required`. |
| `MfaChallengeService` / `MfaChallengeServiceOptions`                                                                        | class             | Stashes and redeems challenges; `lockForCompletion` / `releaseCompletionLock` bound one in-flight completion                                                                                                                                                                                                                                                                                               | Challenges are single-use.            |
| MFA types                                                                                                                   | —                 | `MfaChallengePayload`, `MfaEligibleFactor`, `IssueOrChallengeResult`, `CompleteMfaResult`, `FactorChallengeStartRequest`, `FactorChallengeStartResponse`, `FactorChallengeProof`, `TargetActor`                                                                                                                                                                                                            | —                                     |
| `RecoveryOrchestrator`                                                                                                      | class             | `initiateRecovery`, `issueChannelChallenge`, `verifyChannel`, `completeRecovery`                                                                                                                                                                                                                                                                                                                           | Consults `auth.recovery.allowed`.     |
| `RecoveryChallengeService` / `RecoveryChallengeServiceOptions` / `RecoverySessionService` / `RecoverySessionServiceOptions` | class             | —                                                                                                                                                                                                                                                                                                                                                                                                          | —                                     |
| `RecoveryOrchestratorHooks` / `RecoveryOrchestratorHooksProvider`                                                           | interface / class | —                                                                                                                                                                                                                                                                                                                                                                                                          | —                                     |
| Recovery types                                                                                                              | —                 | `RecoveryReason`, `RecoveryChannel`, `RecoveryAction`, `RecoveryActionKind`, `RecoveryIdentifier`, `RecoveryProof`, `RecoveryEligibleChannel`, `InitiateRecoveryInput`, `InitiateRecoveryResult`, `VerifyChannelResult`, `CompleteRecoveryResult`, `RecoverySessionPayload`, `RecoveryChallengePayload`, `RecoveryChallengeChannel`, `RecoveryChannelChallengeRequest`, `RecoveryChannelChallengeResponse` | —                                     |

### Support verification

| Export                                                                                           | Kind           | Notes                                                 |
| ------------------------------------------------------------------------------------------------ | -------------- | ----------------------------------------------------- |
| `SupportVerificationCodeService` / `SupportVerificationCodeServiceOptions`                       | class          | Verify a caller's identity in a support conversation. |
| `SupportVerificationSecretRepository`                                                            | abstract class | —                                                     |
| `SupportVerificationSecret`, `SupportVerificationIssueResult`, `SupportVerificationVerifyResult` | interfaces     | —                                                     |

### API keys (`src/apikey/`)

| Export                                                                                                  | Kind           | Notes                                                                                                                 |
| ------------------------------------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------- |
| `ApiKeyService` / `ApiKeyServiceOptions`                                                                | class          | Issue, validate, rotate, revoke. `authenticate(token)` mints the session.                                             |
| `API_KEY_SESSION_POLICY`, `MFA_SATISFIED_OR_API_KEY_POLICY`                                             | constants      | Policy names for machine routes. `requirePolicy()`'s default rejects key sessions.                                    |
| `getApiKeyClaim`                                                                                        | function       | `(session) => ApiKeySessionClaim \| undefined`. How a rule spots a machine caller.                                    |
| `SESSION_SCOPE_POLICY`, `getSessionScopes`                                                              | const/function | Scope check for OAuth grants and keys alike. An undelegated session passes.                                           |
| `ApiKeyRepository`                                                                                      | abstract class | `secretHash` needs a **unique index**; it is the hot-path lookup key.                                                 |
| `ApiKey`, `ApiKeyCreateInput`, `ApiKeyUpdate`, `ApiKeyUpdatePatch`, `ApiKeyListOptions`, `ApiKeyIssued` | interfaces     | `ApiKeyIssued.token` is the only place the plaintext token exists.                                                    |
| `ApiKeyValidation`, `ApiKeyRejectionReason`                                                             | types          | Discriminated result, never a throw — a handler that throws stops the chain.                                          |
| `ApiKeySessionClaim`                                                                                    | interface      | Placed at `session.claims.apiKey`. Its presence is how a policy spots a machine caller.                               |
| `formatApiKeyToken`, `parseApiKeyToken`, `hashApiKeyToken`, `apiKeyHint`                                | functions      | `{prefix}_{type}_{body}{crc32}`. Parse is checksum-verified and does no I/O.                                          |
| `ApiKeyTokenParts`, `ParsedApiKeyToken`                                                                 | interfaces     | `{ prefix, type?, body }`, the input to `formatApiKeyToken`, and `{ type?, body }`, the output of `parseApiKeyToken`. |
| `API_KEY_CHECKSUM_LENGTH`, `API_KEY_HINT_LENGTH`                                                        | constants      | `6` and `8`.                                                                                                          |
| `encodeBase62`, `crc32`                                                                                 | functions      | Pure codec pieces. `encodeBase62` pads to a constant width — see Gotchas.                                             |

### OAuth authorization server (`src/oauth/`)

The core of an OAuth 2.1 authorization server for MCP clients (claude.ai connectors, Claude Code).
The package owns validation, codes, clients, and tokens; the consumer owns every route, the consent
UI, and the RFC error rendering. Everything here is pure or cache-backed, never HTTP.

| Export                                                                                                                                                  | Kind           | Notes                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OAuthClient`, `OAuthClientKind`, `OAuthTokenEndpointAuthMethod`                                                                                        | types          | `kind` is `preregistered`, `dynamic`, or `metadata_document`. `secretHash` is SHA-256 hex, never the secret.                                                           |
| `AuthorizationRequest`, `TokenRequest`, `TokenResponse`, `OAuthErrorCode`                                                                               | types          | Request and response shapes. The two wire shapes use RFC names (`grant_type`, `access_token`).                                                                         |
| `OAuthError` / `IsOAuthError`, `OAuthErrorBody`                                                                                                         | class          | `extends HttpError` (400, or 401), `details = { error, error_description }`. `toBody()` is the RFC 6749 §5.2 body.                                                     |
| `redirectUriMatches`, `validateRegisteredRedirectUri`, `isLoopbackRedirectUri`                                                                          | functions      | Exact match; loopback (`localhost`, `127.0.0.1`, `[::1]` over http) ignores the port. Anything else must be `https:`.                                                  |
| `describeRedirect`                                                                                                                                      | function       | `(redirectUri, registered) => { host, loopbackOnly }` for the consent screen.                                                                                          |
| `verifyPkceS256`, `isPkceS256Challenge`                                                                                                                 | functions      | RFC 7636 alphabet and length, constant-time compare. `S256` only.                                                                                                      |
| `buildAuthorizationServerMetadata`, `authorizationServerMetadataUrl`, `wellKnownUrl`, `AuthorizationServerMetadataInput`, `AuthorizationServerMetadata` | functions      | RFC 8414 document. `registration_endpoint` only when given; CIMD advertised only when the input says so.                                                               |
| `buildProtectedResourceMetadata`, `protectedResourceMetadataUrl`, `ProtectedResourceMetadataInput`, `ProtectedResourceMetadata`                         | functions      | RFC 9728 document, and the URL for a `WWW-Authenticate` challenge's `resource_metadata`.                                                                               |
| `OAuthClientRepository`                                                                                                                                 | abstract class | Consumer-implemented. Stores `preregistered` and `dynamic` clients. `deleteExpired` is never called for you.                                                           |
| `OAuthClientOptions`                                                                                                                                    | class          | `(dynamicClientLifetime = 90 days, dynamicClientIdPrefix = 'dyn', maxRedirectUris = 10)`. Shared by registration and resolution.                                       |
| `DynamicClientRegistrationService`, `DynamicClientRegistrationResponse`                                                                                 | class          | RFC 7591 for public clients only. `register(body)` answers `{ client, response }`; the route answers 201.                                                              |
| `ClientIdMetadataDocumentResolver`, `ClientIdMetadataDocumentResolverOptions`, `isClientIdMetadataDocumentUrl`                                          | class          | Fetches an https `client_id`'s JSON document, no redirects, size-capped, cached for its `max-age` clamped. Failures are cached for `failureCacheTtl`.                  |
| `OAuthClientResolver`, `OAuthClientCredentials`, `parseBasicClientCredentials`                                                                          | class          | `resolve(id)`, `authenticate(credentials)` (401 `invalid_client`), `recordUse(client)` extends a dynamic client.                                                       |
| `createOAuthClientSecret`, `hashOAuthClientSecret`                                                                                                      | functions      | Show-once secret for a pre-registered client, and its SHA-256 hex digest.                                                                                              |
| `parseAuthorizationRequest`, `AuthorizationRequestQuery`, `AuthorizationRequestPolicy`, `AuthorizationRequestParseResult`                               | function       | `valid`, `redirect` (bounce the error to the client), or `refuse` (never redirect). `redirect_uri` and PKCE `S256` required.                                           |
| `AuthorizationRequestStore`, `AuthorizationRequestStoreOptions`                                                                                         | class          | `stash(request, subject)` for 10 minutes; `take(id, subject)` once. Another subject's take answers `undefined` and leaves it.                                          |
| `AuthorizationCodeService`, `AuthorizationCodeServiceOptions`, `AuthorizationConsent`, `IssuedAuthorizationCode`, `AuthorizationCodeVerification`       | class          | 60-second single-use codes bound to client, exact `redirect_uri`, PKCE, and resource. Every failure is `invalid_grant`.                                                |
| `buildAuthorizationRedirect`, `AuthorizationRedirectParams`                                                                                             | function       | Adds `code`/`error`, `state`, and RFC 9207 `iss` to the redirect URI, keeping its own query.                                                                           |
| `OAuthGrantRepository`, `OAuthGrant`, `OAuthGrantInput`                                                                                                 | abstract class | Optional, consumer-implemented. One grant per (client, subject, resource); a revoked one refuses refresh. Revoking is yours.                                           |
| `OAuthSessionClaim`, `getOAuthSessionClaim`                                                                                                             | function       | `session.claims.oauth` on every session the token endpoint mints: `{ clientId, clientName?, resource, scope, grantId? }`.                                              |
| `OAuthAuthorizationServerOptions`                                                                                                                       | class          | `(issuer, authorizationEndpoint, tokenEndpoint, resources, scopesSupported, registrationEndpoint?, sessionExpiration?)`. DCR is on when `registrationEndpoint` is set. |
| `OAuthTokenEndpoint`, `OAuthTokenRequestHeaders`                                                                                                        | class          | `exchange(body, headers)`: `authorization_code` mints a resource-bound session; `refresh_token` rotates it, guarded by client and grant.                               |
| `OAuthAuthorizationServer`, `AuthorizationContextResult`                                                                                                | class          | The facade: `metadata`, `resourceMetadata`, `describeAuthorizationRequest`, `approve`, `deny`, `register`, `token`. Register **scoped**.                               |

### Audit (`src/audit/`)

| Export                                                                                                                                                                                                                                                                                | Kind           | Notes                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------- |
| `AuditSink`                                                                                                                                                                                                                                                                           | abstract class | The consumer's seam. `record(event)`. Unbound, nothing is recorded.                         |
| `AuditRecorder` (+ `AuditOptions`)                                                                                                                                                                                                                                                    | class          | Stamps `occurredAt` and applies the failure policy. Services inject **this**, not the sink. |
| `NoopAuditSink`, `LoggingAuditSink`, `CompositeAuditSink`                                                                                                                                                                                                                             | classes        | Composite offers the event to every member, then rethrows what failed.                      |
| `AuditEvent`, `AuthenticationAuditEvent`, `AuditEventInput`                                                                                                                                                                                                                           | types          | `AuditEvent<TType, TData>` is how a domain declares its events.                             |
| `SessionAuditEvent`, `ApiKeyAuditEvent`, `PasswordAuditEvent`, `EmailAuditEvent`, `PhoneAuditEvent`, `AuthenticatorAuditEvent`, `FidoAuditEvent`, `FederatedAuditEvent`, `MfaAuditEvent`, `RecoveryAuditEvent`, `OAuthAuditEvent`                                                     | types          | One union per emitting domain; `AuthenticationAuditEvent` unions them all.                  |
| `AuditSessionData`, `AuditApiKeyData`, `AuditSessionFactor`, `AuditFederatedIdentity`, `AuditMfaFactor`, `AuditEmailIssueMethod`                                                                                                                                                      | interfaces     | Event payloads. `AuditSessionData.claims` passes through whole — see Gotchas.               |
| `AuditEventBase`, `AuditEventContext`                                                                                                                                                                                                                                                 | interfaces     | `context` is filled by the app's sink, never by this package. See Gotchas.                  |
| `AuditEventCategory`, `AuditOutcome`                                                                                                                                                                                                                                                  | types          | `'failure'` always means a credential verdict, never an infrastructure fault.               |
| `SessionValidationFailureReason`, `PasswordVerifyFailureReason`, `ChallengeFailureReason`, `AuthenticatorFailureReason`, `FidoFailureReason`, `FederatedFailureReason`, `FederatedLinkRejectedReason`, `FederatedStepUpRejectedReason`, `MfaFailureReason`, `RecoveryRejectionReason` | types          | Reason-code unions carried by the failure and rejection events.                             |
| `AUDIT_SINK_FAILED_EVENT`                                                                                                                                                                                                                                                             | constant       | Logged when a sink throws outside strict mode. **Alert on it.**                             |

### Helpers (`src/helpers.ts`)

| Export                     | Kind     | Shape                                                                               | Notes                                                                    |
| -------------------------- | -------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `matchesFactorConstraints` | function | Matches a session factor against a `StepUpRequirement`-style constraint set         | Used by the recency and assurance policies.                              |
| `isFactorRecent`           | function | `(factor: AuthenticationSessionFactor, now: DateTime, within: Duration) => boolean` | —                                                                        |
| `maskEmail`                | function | `(value: string) => string` — `jordan@example.com` → `j*****@example.com`           | Used for pre-auth channel labels.                                        |
| `maskPhone`                | function | `(value: string) => string` — `+12025550123` → `•••• 23`                            | Used for pre-auth channel labels.                                        |
| `timingSafeCompare`        | function | `(a: string, b: string) => boolean` — constant-time secret comparison               | Compares byte lengths, so multibyte input cannot throw.                  |
| `normaliseSessionDevice`   | function | `(device) => SessionDevice \| undefined`                                            | Trims, drops blanks, clamps the UA. `undefined` for an empty block.      |
| `describeSession`          | function | `(session) => DescribedSession`                                                     | Display projection for a session list; ISO timestamps, flattened device. |
| `MAX_USER_AGENT_LENGTH`    | constant | `512`                                                                               | Matches what both consumers already clamp to.                            |

## Canonical usage

```typescript
import {
  AuthenticationSchemeHandler,
  AuthenticationHandlerMap,
  JwtAuthenticationHandler,
  JwtAuthenticationIssuerMap,
  AuthenticationSessionService,
  AuthenticationSessionServiceOptions,
  AuthenticationPolicyMappings,
  type AuthenticationPolicyContexts,
} from '@maroonedsoftware/authentication';
import { Duration } from 'luxon';

// Scheme dispatch — keys MUST be lowercase
registry.register(JwtAuthenticationHandler).useClass(JwtAuthenticationHandler).asSingleton();

registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('bearer', JwtAuthenticationHandler);
registry.register(AuthenticationSchemeHandler).useClass(AuthenticationSchemeHandler);

// Two kinds of credential on one scheme: chain them, most specific first.
// registry.register(AuthenticationHandlerChain).useArray(AuthenticationHandlerChain)
//   .push(McpAuthenticationHandler)
//   .push(JwtAuthenticationHandler);
// registry.register(ChainedAuthenticationHandler).useClass(ChainedAuthenticationHandler).asSingleton();
// registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('bearer', ChainedAuthenticationHandler);

// Sessions
registry.register(AuthenticationSessionServiceOptions).useValue(
  new AuthenticationSessionServiceOptions(
    'https://auth.example.com',
    ['https://api.example.com'],
    Duration.fromObject({ days: 30 }), // session: how long a sign-in lasts
    Duration.fromObject({ days: 30 }), // refresh token: never outlives its session
    undefined, // refreshReuseGrace
    Duration.fromObject({ minutes: 15 }), // access token
  ),
);

// Policies — bundled mappings spread into your registry
const policies = new PolicyRegistryMap();
for (const [name, cls] of Object.entries(AuthenticationPolicyMappings)) policies.set(name, cls);

type AppPolicies = AuthenticationPolicyContexts & { 'billing.active': { subject: string } };
```

The MFA flow — the orchestrator is a state machine, you own delivery and token minting:

```typescript
// 1. Primary factor succeeded
const result = await mfa.issueOrChallenge(actor, primaryFactor);

if (result.kind === 'allow') {
  const session = await sessions.createSession(actor.id, claims, primaryFactor);
  return sessions.issueTokenForSession(session.sessionToken);
}

// 2. Client picked a method — you deliver the code out of band
const challenge = await mfa.issueFactorChallenge(result.mfaChallengeId, { method: 'phone' });
if (challenge.code) await sms.send(challenge.recipient, challenge.code);

// 3. Client submitted the proof
const completed = await mfa.completeMfa(result.mfaChallengeId, { method: 'phone', code });
const session = await sessions.createSession(completed.actor.id, claims, completed.primaryFactor, completed.secondaryFactor);
```

### OAuth authorization server wiring

The package owns no HTTP. Register the pieces, then write the routes against the facade. Every
refusal is an `OAuthError`: render `toBody()` with its `statusCode` and headers on the RFC routes.

```typescript
registry.register(OAuthClientRepository).useClass(MyOAuthClientRepository).asSingleton();
registry.register(OAuthGrantRepository).useClass(MyOAuthGrantRepository).asSingleton(); // optional
registry.register(OAuthClientOptions).useValue(new OAuthClientOptions());
registry.register(ClientIdMetadataDocumentResolverOptions).useValue(new ClientIdMetadataDocumentResolverOptions());
registry.register(ClientIdMetadataDocumentResolver).useClass(ClientIdMetadataDocumentResolver).asSingleton(); // optional
registry.register(OAuthClientResolver).useClass(OAuthClientResolver).asSingleton();
registry.register(DynamicClientRegistrationService).useClass(DynamicClientRegistrationService).asSingleton(); // optional
registry.register(AuthorizationRequestStoreOptions).useValue(new AuthorizationRequestStoreOptions());
registry.register(AuthorizationRequestStore).useClass(AuthorizationRequestStore).asSingleton();
registry.register(AuthorizationCodeServiceOptions).useValue(new AuthorizationCodeServiceOptions());
registry.register(AuthorizationCodeService).useClass(AuthorizationCodeService).asSingleton();
registry
  .register(OAuthAuthorizationServerOptions)
  .useValue(
    new OAuthAuthorizationServerOptions(
      origin,
      `${origin}/oauth/authorize`,
      `${origin}/api/oauth/token`,
      [`${origin}/api/mcp`],
      ['mcp'],
      `${origin}/api/oauth/register`,
    ),
  );
// Both reach the scoped AuthenticationSessionService.
registry.register(OAuthTokenEndpoint).useClass(OAuthTokenEndpoint).asScoped();
registry.register(OAuthAuthorizationServer).useClass(OAuthAuthorizationServer).asScoped();
```

On the resource's route, validate bearer tokens with `lookupSessionFromJwt(token, false, resource)`;
everywhere else pass nothing, and resource tokens are refused. Answer a 401 there with
`WWW-Authenticate: Bearer resource_metadata="${protectedResourceMetadataUrl(resource)}"`.

## Caller responsibilities (OIDC)

`OidcFactorService` holds no browser state, so it cannot tell which browser started a flow. Three
checks belong to the app:

- **Bind `state` to the browser.** `completeAuthorization` trusts whichever stored state record the
  callback's `state` names; the PKCE verifier and nonce live in that record, so they do not help.
  Store the `state` that `beginAuthorization` returns in a cookie or session for that browser, and
  refuse a callback whose `state` that browser did not start. Without this, an attacker can begin a
  `link` for their own account and send the IdP URL to a victim: the victim's identity is linked to
  the attacker's account. The same gap allows login CSRF on `sign-in`.
- **Match the actor.** On `stepped-up` and `linked` results, check that `result.actorId` is the
  actor of the current session before acting on it.
- **Allow-list `redirectAfter`.** It is returned exactly as `beginAuthorization` received it and is
  not validated. Redirecting to it unchecked is an open redirect. Only its length is bounded: the OIDC and
  OAuth2 `beginAuthorization` refuse one over `maxRedirectAfterLength` on their options (2048) with a 400.

## Rules for generated code

- **Register `AuthenticationHandlerMap` keys in lowercase.** The scheme handler lowercases the
  inbound scheme before lookup, so a `'Bearer'` key never matches.
- Compare against `invalidAuthenticationSession` by identity (`===`), not by inspecting fields.
- **A handler declines by returning the sentinel, and throws only for misconfiguration.**
  `ChainedAuthenticationHandler` relies on that split: a sentinel moves to the next handler, a
  throw stops the chain. A handler that threw on a bad credential would make one member of a
  chain able to reject a credential meant for another.
- **Chain members do not log a decline.** Every credential is declined by all but one member, so a
  per-handler log line fires on every request. `ChainedAuthenticationHandler` takes a `Logger` and
  logs once, at `debug`, only when no member accepted the credential.
- **One handler per scheme.** To put two kinds of credential on `bearer` (a session JWT and a
  service's static token, say), register `ChainedAuthenticationHandler` for the scheme and put the
  real handlers in an `AuthenticationHandlerChain`, most specific first.
- Implement `FactorRepository` methods per factor. Implement `findFactor` only when the lookup value
  is genuinely globally unique (email, OIDC `sub`, FIDO credential id) — see Gotchas.
- The orchestrators do **not** deliver codes. `issueFactorChallenge` returns the code and recipient
  for `phone` and `email`; sending it via SMS or email is yours.
- **An email factor holds one pending challenge slot per verification method.** `alreadyIssued` is
  answered per method, so a pending OTP never suppresses a magic link send (or the reverse), and
  redeeming one method leaves the other's challenge pending. Pass the expected method as the third
  argument to `verifyEmailChallenge` (or as `issueMethod` on an email `FactorChallengeProof` /
  `RecoveryProof`) on any route that serves only one flow: a mismatch is refused with a 404 before
  the code is checked, so a magic link callback cannot be used to guess at an OTP.
- The orchestrators do **not** mint sessions. Call `createSession` / `issueTokenForSession` yourself
  from the returned data.
- **Authenticator codes are single-use, and the repository has to help.** `validateFactor` advances
  an HOTP factor's stored `counter` past the matching step via
  `AuthenticatorFactorRepository.updateFactorCounter`, and marks a consumed TOTP step in cache under
  `authenticator_factor_consumed_{actorId}_{factorId}_{step}`. HOTP counters are marked there too, but
  only briefly, so a repository that no-ops `updateFactorCounter` leaves HOTP codes valid forever.
  `updateFactorCounter` must only ever raise the counter (`SET counter = GREATEST(counter, $1)`), since
  two calls can arrive out of order. The enrolment code is spent as well. HOTP looks ahead of the stored
  counter, never behind it.
- **One-time codes are limited twice, and both answers are a 429.** `maxVerificationAttempts` (5) wrong
  codes destroy an email or phone challenge or registration, and `maxAttemptsPerWindow` (20) wrong codes
  in `attemptWindow` (1 hour) refuse further codes for that factor, or that address being registered,
  without checking them, however many codes are requested. Show the user "try again later" on a 429; do
  not respond by issuing another challenge. The second limit lets someone who can request codes for an
  address block code sign-in to it for up to the window, so rate-limit the route that issues them too.
  Magic links are exempt.
- **A `registrationId` is tied to one address.** Re-using it with a different email address, phone number
  or email method issues a new code and voids the old one, answering `alreadyRegistered: false`, so send
  the code whenever that is false.
- **Bind authenticator and passkey setups to the session that starts them.** An actor has one open
  setup per factor type, and an id-less `registerAuthenticatorFactor` / `registerFidoFactor` call
  without a binding always supersedes it and issues a fresh secret or challenge: the actor alone
  does not say which session asked. Pass a `binding` (a digest of the session token, say; only its
  SHA-256 is cached) to resume the same setup on repeat visits, and pass the same value to
  `createAuthenticatorFactorFromRegistration` / `createFidoFactorFromRegistration`, which refuse a
  mismatch with a 400. Do not mint your own ids or touch the `*_factor_registration_{actorId}`
  cache key to get this; it is internal.
- **Registration completion spends the registration before calling `createFactor`.** So one
  registration never creates two factors. A `createFactor` that throws leaves nothing to retry:
  start a new registration.
- **`completeMfa` checks eligibility twice, on purpose.** The method (and, for an authenticator
  proof, the `methodId`) is checked before the proof reaches a factor service, so an ineligible
  proof cannot spend the single-use sub-challenge behind it; the full `methodId` check runs again
  after verification, because challenge-based proofs only resolve to a factor at that point. One
  completion runs at a time: a concurrent second call gets a 409, and the lock is released when a
  proof fails so a typo does not strand the challenge.
- **`RecoveryOrchestrator` revokes sessions only when it was given the session service.**
  `resetPassword`, `rebindMfaFactor`, and `fullRecovery` call `revokeAllForSubject(actorId, 'recovery')` when an
  `AuthenticationSessionService` was passed to the constructor (bind it in DI and this is the
  default). Construct the orchestrator without one and prior tokens keep working until the caller
  revokes them.
- **Changing or removing a password signs the actor out everywhere, the current session included.**
  `updatePasswordFactor`, `changePassword`, and `deleteFactor` revoke with reason `'credential_change'`
  when an `AuthenticationSessionService` is bound. On a self-service route pass
  `{ keepSessionToken: session.sessionToken }` as the last argument. `{ revokeSessions: false }` opts
  out. `password.sessions_not_revoked` means no session service was bound: alert on it.
- **A recovery session performs one action.** The `grantedActions` of a `full_recovery` session are
  alternatives, so do everything a full recovery needs in `onFullRecovery`, not in a second
  `completeRecovery`, which is a 404. The session is redeemed before the action and put back, for its
  remaining time, when the action throws, so a hook may run again after a failure: make hooks safe to
  repeat.
- **Only a recovery code completes `mfa_recovery` or `full_recovery`.** The default `RecoveryAllowedPolicy`
  denies `email` and `phone` for them with `mfa_recovery_requires_recovery_code` or
  `full_recovery_requires_recovery_code`, unless `recoveryAdminApproved` is set. An actor with no codes
  left needs that approval: subclass the policy to set it from your support tooling.
  The orchestrator asks the policy again with `channel` when a channel is issued and when it is verified,
  so a policy that replaces the default must check `channel` too, or an inbox alone recovers an account.
- **Bind an `AuditSink` for audit.** It covers the whole package, carries a common envelope, and
  attributes an `actorId` on validation failures. It replaces `AuthenticationSessionHooks`, which is
  gone. Alert on `session.refresh_reuse_detected` — it is a token-theft signal.
- **Set `refreshReuseGrace` for clients that refresh concurrently or retry.** MCP hosts do both, and
  without a grace their second presentation of a refresh token revokes their own session. Inside
  the window a reuse gets the pair the first exchange issued and records
  `session.refresh_reuse_within_grace`; after it, or when the `guard` refuses or the session is
  gone, the family is revoked as before. Keep it to seconds, since a stolen token replayed inside
  the window gets the pair too.
- Spread `AuthenticationPolicyMappings` into your `PolicyRegistryMap` rather than listing eleven
  bindings, and intersect `AuthenticationPolicyContexts` into your `Policies` type.
- Use `requirePolicy()` from `@maroonedsoftware/koa` on routes rather than reading
  `ctx.authenticationSession` and branching by hand.
- Never log a session token, refresh token, OTP code, or password.
- Use Luxon `Duration` for every lifetime.
- Rotate rather than mutate: `rotateSession` on a privilege change, so `familyId` and theft
  detection stay intact. That includes a factor verified or enrolled on a signed-in session: pass
  it as `rotateSession`'s `factor` rather than following the rotation with `updateSession`, or
  pass `{ rotate: true }` to `createOrUpdateSession`. Without that option `createOrUpdateSession`
  adds the factor in place and keeps the pre-elevation token alive. Rotate as the last step of the
  request, after your own fallible database work: a rollback cannot undo the cache write.
- **Never redirect on a `refuse`.** `parseAuthorizationRequest` answers `refuse` when the client or its
  `redirect_uri` cannot be trusted; show that error to the user. Only a `redirect` result goes back to
  the client, always through `buildAuthorizationRedirect` so it carries `iss`.
- **Authorization codes are single use, and a failed redemption spends one.** The code is claimed with
  `cache.add` before it is read. Do not add a retry around `redeem`.
- **`expectedAudience` is what keeps a resource token off other routes.** A session created with its
  own `audience` mints every token for it, and `lookupSessionFromJwt` / `refreshSession` accept it
  only when the caller passes that audience. Pass it on the resource's route and nowhere else;
  passing nothing means the configured service audience, so ordinary routes refuse resource tokens
  with no extra code.
- **The OAuth routes are the consumer's; keep them thin.** Pass the parsed body and the
  `Authorization` header to `OAuthAuthorizationServer.token`, answer `Cache-Control: no-store`, and
  render an `OAuthError` as `toBody()` with its status and headers. Never let the default error
  renderer answer an RFC endpoint: its body shape is not RFC 6749's.
- Build consent from `describeAuthorizationRequest` and decide it with `approve` / `deny` by
  `requestId`, never by re-reading the query: the user consents to what the server validated.
  Pass the consenting session's `claims` and `factors` as the consent; the client's session is
  minted from exactly those.
- Bind a refresh to more than possession with `refreshSession`'s `guard`, not by looking the session
  up first: `lookupSessionFromJwt` refuses refresh tokens, and the guard runs after the `jti` is
  claimed, so a refusal spends the token.
- End a session from its refresh token with `revokeByRefreshToken`, not `refreshSession`: a
  refresh spends the `jti` and mints a pair the logout then has to throw away, and it throws on
  every failure a logout should ignore.

## Gotchas

- **`AuthenticationFactorMethod` has no `'oauth2'` member**, despite `OAuth2FactorService` existing.
  An OAuth2 login has to be recorded under one of the six listed methods (`'oidc'` is the usual
  choice). Do not assume the factor list and the service list line up.
- **API keys are hashed with SHA-256, not Argon2id.** A 32-byte random token cannot be guessed, so
  a memory-hard KDF on the authentication hot path buys nothing and costs a denial-of-service
  vector. The single digest is also what makes `secretHash` an index key, so validation is one read
  rather than a scan-and-verify over every active hash. Do not "upgrade" it to a password hash.
- **An API key session has one factor, so `requirePolicy()` rejects it.** That is deliberate: a
  machine credential must not reach an MFA-gated route by accident. Machine routes opt in with
  `API_KEY_SESSION_POLICY`, or `MFA_SATISFIED_OR_API_KEY_POLICY` for a route serving both.
- **Nothing revokes an API key when its owner is deleted.** This package does not know your account
  lifecycle. Call `ApiKeyService.revokeAllForOwner` from your own block and delete flows.
- **`'auth.api.key.allowed'` runs on every machine request** with `operation: 'validate'`. Keep any
  override cheap and cache anything that needs I/O.
- **`PasswordStrengthProvider` makes a live network call.** The HaveIBeenPwned matcher is wired to
  `fetch` in the constructor, so every strength check hits an external API. That means latency on
  your signup path, and a hard dependency on outbound network in tests. Stub the provider in tests.
- **`ensureStrength` requires a score of 3 or higher** out of 4. That is stricter than many products
  expect and it throws rather than returning a result.
- **`RecoveryOrchestratorHooks` is unguarded, unlike audit.** A throw there aborts the recovery,
  deliberately: `onRebindMfaFactor` is where the application mutates the factor, so a failure to do
  that work must not look like success. Do not model an observer on it. For the same reason
  `rebindMfaFactor` with no `onRebindMfaFactor` bound is a 501, and leaves the recovery session unspent.
- **An audit sink failure is swallowed by default, but it is logged.** `AuditRecorder` catches, logs
  `AUDIT_SINK_FAILED_EVENT` at `error`, and lets the operation continue, so an audit store outage
  cannot become a login outage. Alert on that event or the outage is invisible. `AuditOptions.strict`
  inverts it: a sink failure aborts the operation, which is what some compliance regimes require and
  which makes a sink outage a login outage. Choose deliberately.
- **`AuditSessionData.claims` passes through whole.** An app that stamps `loginIp` / `loginUserAgent`
  onto a session at login needs them back on a later revoke, which happens on a different request
  where the live context describes the wrong caller. So whatever you put in `claims` reaches your
  sink: do not store a secret there.
- **`session.rotated` is one event, not two.** A rotation is a single record naming both tokens, so
  a consumer never has to correlate a create with a revoke to see one session replace another.
- **`password.verify.rate_limited` is its own event, not a `verify.failed` reason.** A wrong password
  is one person mistyping; a burst of rate-limit refusals is the lockout signal. Collapsing them
  hides the burst in the counts.
- **`recovery.initiated` with no `actorId` is a probe.** The package deliberately issues a challenge
  for an unknown identifier so a caller cannot enumerate accounts, so an event with no actor means
  someone testing addresses. Alert on the rate. `eligibleChannelCount` is 0 for every decoy, including
  one for a known actor the policy refused.
- **`recovery.channel.rejected` with `sub_challenge_mismatch` is an attack, not a user error.** It
  means a proof issued against one account was presented on another account's challenge. Same for
  `mfa.failed` with `post_verification_mismatch`, which is a defence-in-depth trip.
- **`recovery.sessions_not_revoked` is a misconfiguration alarm.** It fires when the orchestrator has
  no `AuthenticationSessionService` bound, which silently leaves every pre-recovery token working.
- **`authenticator.validation.replayed` is not an `invalid_code`.** A correct-but-replayed code means
  someone observed a valid one, which is interception rather than a typo. Same reasoning as the
  password rate limit: keep the signal separable.
- **A challenge event never carries its code.** The email, phone, and authenticator services all
  return a code or token to their caller for delivery. None of that reaches an event, and the
  registration URI and QR code carry the TOTP secret too.
- **OIDC registry lookups are async, and the source is consulted on every one.** A settings-backed
  `OidcProviderSource` makes providers appear and change without a restart, but it also runs on every
  begin and callback, so cache the expensive part (a query, a secret decryption) inside the source.
  Discovery is cached per provider name under a fingerprint of issuer, client id, client secret, and
  `allowInsecureIssuer`: a rotated secret rediscovers, an unchanged row does not.
- **A provider's `name` is stored on its factors.** Renaming one in the source orphans every factor
  created through it. Treat it as a permanent slug.
- **A `link` whose identity belongs to another account is a 409, not a result.** `completeAuthorization`
  records `oidc.link.rejected` with `subject_taken` and throws, so a callback cannot mint a session for
  the other account. Every `OidcAuthorizationResult` carries `intent`; branch on it to keep the
  caller's session on a link.
- **Per-request `authorizeParams` only forward `login_hint`, `max_age`, `prompt`, `acr_values`.** They
  merge over the provider's `authorizeParams` and win. Any effective `max_age` (either side) is stored
  with the state and passed to openid-client's code grant as `maxAge`, so a missing or stale `auth_time`
  fails `completeAuthorization`. Don't rely on `prompt: 'login'` alone for step-up: IdPs may skip it.
- **`step-up` answers `stepped-up` or throws, and changes nothing.** It needs `actorId`, checks the
  returned `(provider, subject)` is that actor's factor (403 and `oidc.step_up.rejected` otherwise), and
  never links, auto-links, creates, or refreshes a factor. Judge `profile.amr` / `acr` / `authTime`
  yourself. An exhaustive `switch` on `result.kind` needs a `'stepped-up'` case.
- **`oidc.linked.auto` / `oauth2.linked.auto` are the takeover-adjacent path.** The package links a
  provider identity to an existing account on a verified-email match alone, so anyone who can get an
  identity provider to assert an address gains that account. Recorded with provider, subject, and
  email so the join can be reviewed.
- **`OidcProviderConfig.trustEmail` replaces `email_verified`, it does not add to it.** When set, its
  answer alone decides whether a sign-in's address auto-links (step 3) or counts as an unverified
  conflict (step 4); fold `profile.emailVerified === true` in yourself if you want it. Asked only for a
  new `(provider, subject)` on `sign-in` with an email, never on link or step-up. A throw fails the
  authorization. `oidc.linked.auto` / `oidc.link.rejected` carry `emailTrust: 'provider' | 'email_verified'`.
  A hook that answers `true` for any address an org's IdP asserts hands that IdP every matching account:
  restrict it to domains the org proved it owns.
- **A blank `userAgent` means absent, and that is load-bearing.** Both adapters set it to `''` when
  the header is missing — Koa's `ctx.get`, and the Fastify plugin explicitly — so
  `normaliseSessionDevice` drops it. Skip that and every session records an empty string.
- **An access token's claims are readable by whoever holds it.** By default an ordinary session's token
  carries its `factors` and `claims`; one for a session with its own `audience`, or an OAuth grant,
  carries only `sessionToken`. `accessTokenContent` (`'session' | 'reference' | string[]`) overrides
  that for every session. On the server read `lookupSessionFromJwt(...).session`, never
  `jwtPayload.claims`.
- **A refresh token cannot outlive its session.** Its `exp` is the sooner of `refreshExpiresIn` and the
  session's `expiresAt`. `expiresIn` is therefore how long a sign-in lasts: for short access tokens on
  a long sign-in, set `accessTokenExpiresIn`, not a short `expiresIn`.
- **An empty audience list accepts nothing.** `expectedAudience: []` refuses every token, and
  `AuthenticationSessionServiceOptions` throws on `[]` or a blank audience.
- **An audience mismatch is refused before the cache is read.** It records `session.validation_failed`
  with `audience_mismatch`, attributed to the token's `sub`. The token was signed by this service, so
  a recurring one means a client is sending one resource's token to another.
- **Client ID Metadata Documents do not defend against DNS rebinding.** The resolver checks the
  client id's hostname (no IP literal, no `localhost`), not the address it resolves to, so a public
  name pointed at a private address is fetched. `ClientIdMetadataDocumentResolverOptions.allowHost` is
  the operator's control; restrict it wherever the server can reach something sensitive.
- **A failed Client ID Metadata Document fetch is remembered for `failureCacheTtl` (30 seconds)**, so a
  client that fixes its document waits that long. This bounds fetches of one URL. It does not bound
  fetches of many different URLs: `allowHost` and a rate limit on the authorize route do that.
- **A replayed authorization code does not revoke the tokens issued from it.** RFC 6749 says it
  SHOULD; the code service never sees the session it produced. The replay is refused and recorded as
  `oauth.token.rejected`.
- **Scopes are advertised and echoed, never enforced.** A session minted for a client carries the
  consenting user's full claims and factors. Authorize on `claims.oauth.resource` and the user's own
  permissions, not on `scope`.
- **Dynamic clients pile up unless you delete them.** Claude registers a new client per connection.
  Each expires `dynamicClientLifetime` after its last use, and `OAuthClientResolver` refuses an
  expired one, but nothing in the package removes the rows: schedule `OAuthClientRepository.deleteExpired`.
- **`serializeSession` is an allowlist, not a spread.** A field added to `AuthenticationSession` and
  forgotten there is returned by `createSession` and gone by the next `getSession` — a bug that only
  appears on the second request. Add to both it and `deserializeSession`.
- **A rotation that overlaps `revokeAllForSubject` answers 401.** The revocation writes a marker
  (`auth_subject_revoked_{subject}`) before it reads the index, and a rotation compares it with the
  session's `revocationMarker` after writing the new session, removing that session if they differ.
  Updates rely on `CacheProvider.update` leaving a deleted entry deleted, so a custom cache whose
  `update` creates entries brings revoked sessions back.
- **`session.device` describes where the session began.** A rotation carries it forward rather than
  re-stamping, since a step-up happens on a live request but the origin has not changed. Pass a block
  to `rotateSession` to override.
- **`verifyPassword` does not say why it refused.** A missing factor, an inactive one, and a wrong
  password all answer `invalid_credentials`; `reset_password` is answered only after the password
  matched. Read the reason from the `password.verify.failed` audit event, never from the response.
- **A deactivated federated factor refuses the identity with a 401.** `OidcFactorService`,
  `OAuth2FactorService`, and the SAML service answer `invalid_factor` for a factor whose `active` is
  false, on sign-in, link, and step-up, and never fall back to an email match. A repository must return
  inactive factors from `findFactor`: hiding them makes the identity look new.
- **`expiresIn` is the default session lifetime, not only the token's.** Shortening it to get
  short-lived access tokens also ends every session created without an explicit lifetime that soon.
  Set `accessTokenExpiresIn` instead and leave `expiresIn` at the session lifetime.

- **A step-up does not extend a session.** `rotateSession` and `updateSession` keep the session's
  `expiresAt` when no `expiration` is passed (before, they reset it to `now + expiresIn`). A caller
  that relied on `updateSession` as a sliding keep-alive must now pass the lifetime explicitly.
- **The package does not parse user agents.** `SessionDevice.label` is the application's to compose:
  doing it well needs a signature database that goes stale, and doing it badly is worse than not.
- **`SessionDevice.ipAddress` is not validated.** Stored as given. An app writing it to a Postgres
  `inet` column owns that check.
- **The package never fills `AuditEventContext`.** It sits at L2 alongside the HTTP adapters, so it
  cannot reach a request. Fill `correlationId`, `ipAddress`, and the rest in your own request-scoped
  sink.
- **`outcome: 'failure'` is always a credential verdict.** Events are emitted at the decision point,
  never from a catch block, so a cache outage or a mailer 503 produces no event rather than a false
  failure. Keep it that way when adding one: an operator's audit feed must not fill with their own
  downtime.
- **`FactorRepository.findFactor` is optional.** A service path that needs global lookup against a
  repository that did not implement it fails at runtime, not at compile time.
- **Recovery deliberately cannot be used to probe for account existence.** Started from an
  `identifier`, every step answers a known and an unknown one alike: one channel mirroring the
  identifier under a random `methodId` (plus `recoveryCode` for `mfa_recovery` / `full_recovery`), a
  stand-in `challengeId`, and one 400 `{ code: 'not accepted' }` for any refused proof, a 429 from the
  factor service included. An identifier that cannot recover an account gets a decoy challenge. Do not
  "fix" that by returning a 404.
- **`alreadyIssued` and `decoy` from `issueChannelChallenge` are for the server.** Both are true for a
  decoy: deliver nothing, and never forward them, the recipient, or the code to the client.
- **`initiateRecovery({ actorId })` without an `identifier` lists every email and phone factor**, masked.
  Use it only for a caller known to be the actor. For phone recovery, resolve the actor yourself and
  pass `identifier` and `actorId` together, or the `identifier` alone when nobody has the number.
- **`verifyChannel` binds the proof to the parent challenge.** Email and phone proofs must carry
  the `channelChallengeId` stitched on by `issueChannelChallenge`, and the verified factor must be
  on the challenge's eligible list. Without both, a sub-challenge issued against the caller's own
  factor could be redeemed against another actor's recovery challenge.
- **`invalidAuthenticationSession` has `DateTime.invalid(...)` fields.** Any arithmetic on them
  yields invalid `DateTime`s rather than throwing, so a missed identity check propagates silently.
- **The scheme handler splits on the first space only**, so schemes with space-separated parameters
  reach the handler intact. A handler that splits again on spaces will corrupt them.
- **Session tokens are the revocation unit, JWTs are not.** A JWT stays cryptographically valid
  until its own `exp`; what makes revocation work is that `lookupSessionFromJwt` checks the cache.
  A validation path that only verifies the signature bypasses revocation entirely.
- **`ARGON2ID_DEFAULTS` is shared with `@maroonedsoftware/encryption`.** Changing the parameters
  there invalidates every existing password hash here.
- **The root barrel is very large** and re-exports 60 files. Import what you need; do not
  `import * as auth`.

## Working inside this package

```
src/
  types.ts                        Session model, factor kinds/methods, hooks, sentinel, token shape
  authentication.handler.ts       AuthenticationHandler, AuthorizationScheme
  authentication.scheme.handler.ts  AuthenticationHandlerMap, AuthenticationSchemeHandler
  chained.authentication.handler.ts ChainedAuthenticationHandler, AuthenticationHandlerChain
  authentication.session.service.ts Sessions, rotation, refresh + theft detection
  helpers.ts                      matchesFactorConstraints, isFactorRecent, maskEmail, maskPhone,
                                  timingSafeCompare, normaliseSessionDevice, describeSession
  jwt/                            JwtAuthenticationHandler, JwtAuthenticationIssuer(+Map)
  basic/                          BasicAuthenticationHandler, BasicAuthenticationIssuer
  factors/
    factor.repository.ts          Factor, FactorRepository
    authorization.callback.types.ts
    password/ email/ phone/ authenticator/ fido/ oidc/ oauth2/ recovery/
                                  each: <name>.factor.service.ts + <name>.factor.repository.ts
  providers/                      argon2id.password.hash, password.hash, password.strength, jwt,
                                  otp (+ mock), pkce, oidc, oauth2, html.redirect
  policies/                       fourteen policies + policy.mappings.ts
  mfa/                            types, mfa.challenge.service, mfa.orchestrator
  recovery/                       types, recovery.challenge.service, recovery.session.service,
                                  recovery.orchestrator
  support/                        types, support.verification.secret.repository,
                                  support.verification.code.service
  apikey/                         types, api.key.token (codec), api.key.repository,
                                  api.key.service, api.key.authentication.handler
  oauth/                          OAuth 2.1 authorization server: oauth.types, oauth.error,
                                  redirect.uri, pkce.s256, authorization.server.metadata,
                                  protected.resource.metadata, oauth.client.options,
                                  oauth.client.repository, oauth.client.secret,
                                  dynamic.client.registration.service,
                                  client.id.metadata.document.resolver, oauth.client.resolver,
                                  authorization.request, authorization.request.store,
                                  authorization.code.service, authorization.redirect,
                                  oauth.grant.repository, oauth.session.claim,
                                  oauth.authorization.server.options, oauth.token.endpoint,
                                  oauth.authorization.server
  audit/                          types, audit.sink, audit.recorder, audit.event, and one
                                  <domain>.audit.event.ts per emitting domain
  index.ts                        Barrel
```

Tests are in `tests/`, mirroring `src/`.

Invariants a change must not break:

- **The orchestrators stay pure state machines.** No HTTP shapes, no session minting, no code
  delivery. That separation is what lets one orchestrator serve every app's wire contract.
- Sessions are authoritative and JWTs are references. Any validation path must consult the session
  store, or revocation stops working.
- Refresh-token family tracking is a security control: replaying a consumed token must revoke the
  whole family before `session.refresh_reuse_detected` is recorded. The one exception is a reuse
  inside `refreshReuseGrace`, which returns the pair the first exchange cached and revokes nothing.
  With the option unset, behavior must stay exactly as without it. The consumed sentinel holds the
  claim time as ISO 8601; a legacy `'1'` value means unknown age and is outside the grace.
- Hook failures must stay non-propagating.
- `AuthenticationPolicyMappings` and `AuthenticationPolicyContexts` must stay in sync with
  `AuthenticationPolicyNames`. All three live in `policy.mappings.ts` for exactly that reason.
- Recovery must not leak account existence.
- Password hashing parameters are shared with `@maroonedsoftware/encryption`; changing them is a
  data migration, not a tuning change.
- `cache`, `encryption`, `errors`, `logger`, `policies`, and `utilities` are the internal
  dependencies. `koa` must not become one — the arrow points the other way.

User-visible changes need a changeset in `.changeset/`.
