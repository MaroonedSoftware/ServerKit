# @maroonedsoftware/authentication

## 8.0.0

### Major Changes

- fef6b8c: Security: an access token held by another party no longer carries the session's data. An access token is signed, not encrypted, so its holder can read whatever it carries.

  **Breaking:** the access token of a session with its own `audience`, or of an OAuth grant (`claims.oauth`), carries only its `sessionToken` besides the registered claims. It used to carry the session's `factors` and all of its `claims`. A resource server or client that reads `claims` or `factors` from the token must look the session up instead: `lookupSessionFromJwt` returns it in full.

  Tokens of ordinary sessions are unchanged. The new `accessTokenContent` option, the last argument of `AuthenticationSessionServiceOptions`, sets the content for every session: `'session'` restores the old behaviour, `'reference'` carries only the `sessionToken`, and a list such as `['plan']` carries those claims and no factors.

### Minor Changes

- 526b6f5: Security: changing or removing a password signs the actor out everywhere. Sessions opened with the old password used to stay valid.

  **Default change:** `PasswordFactorService.updatePasswordFactor`, `changePassword`, and `deleteFactor` revoke all of the actor's sessions, including the one making the request, when an `AuthenticationSessionService` is bound in the container. They take a last `options` argument:

  - `keepSessionToken` keeps one session signed in. Pass the current session's token on a "change my password" route.
  - `revokeSessions: false` restores the old behaviour.

  Also new: `revokeAllForSubject` takes `{ exceptSessionToken }`, the `'credential_change'` revocation reason, and the audit events `password.sessions_revoked` and `password.sessions_not_revoked` (no session service bound). An exhaustive `switch` over `SessionRevocationReason` or the audit event types needs the new cases.

- 52dd812: Security: `PasswordFactorService.verifyPassword` no longer reveals the state of an account to a caller who does not know its password.

  - A missing or inactive factor answers 401 `invalid_credentials`, the same as a wrong password. It answered `invalid_factor`.
  - `reset_password` is answered only when the password was right. It was answered before the password was checked.
  - A missing factor costs one password hash, so the response time no longer gives it away.

  A client that branched on `invalid_factor` for passwords has to stop. The `password.verify.failed` audit event still carries the real reason.

- 8cf0179: Stop account recovery from revealing whether an account exists. When `initiateRecovery` is given an `identifier`, every step of the flow now answers a known and an unknown one alike.

  - `initiateRecovery` returns one channel that mirrors the identifier, plus `recoveryCode` for `mfa_recovery` and `full_recovery`, less what the policy refuses. It used to list every email and phone factor of a known account, and nothing for an unknown one. `methodId` is a random stand-in for the factor id.
  - `issueChannelChallenge` answers an identifier with no account as if it had one, with `alreadyIssued: true` and the new `decoy: true`. Deliver nothing for it, and do not forward either field to the client. `challengeId` is a stand-in too, and `expiresAt` is that of the recovery challenge.
  - `verifyChannel` refuses every bad proof with a 400 `{ code: 'not accepted' }`, where it used to pass on the factor service's 400, 401, 404, or 429.
  - When the policy refuses a known account, the refusal is recorded in the audit trail but the caller gets a decoy. It gets a 403 only when the policy also denies the reason without an `actor`.
  - `identifier` and `actorId` can be passed together, which is how to recover by phone number.

  A flow started from an `actorId` alone is unchanged, and still lists every channel on file.

- ecb1f7f: Require a recovery code for `mfa_recovery`, so that one mailbox or phone number can no longer reset the password and then replace the second factor.

  - The default `RecoveryAllowedPolicy` denies `email` and `phone` for `mfa_recovery` with `mfa_recovery_requires_recovery_code`, and an actor with no recovery codes with `mfa_recovery_not_authorised`. To allow either for an approved actor, subclass the policy and set `recoveryAdminApproved`.
  - `initiateRecovery` offers only the channels the policy accepts, for every reason.
  - `completeRecovery` revokes the actor's existing sessions after `rebindMfaFactor`, as it does for `resetPassword` and `fullRecovery`.
  - `completeRecovery` answers `rebindMfaFactor` with a 501 when no `onRebindMfaFactor` hook is bound. It used to report success without changing anything.

- 5912f80: Close races in account recovery.

  - `completeRecovery` redeems the recovery session before it acts, so two concurrent calls can no longer both perform an action. When the action fails, the session is put back for the time it had left. A `full_recovery` session was already spent by its first action; it is now documented that its `grantedActions` are alternatives.
  - `verifyChannel` answers 404 when a concurrent call has already redeemed the challenge, instead of minting a second recovery session.
  - `issueChannelChallenge` no longer extends the life of the recovery challenge, or brings back one redeemed in the meantime.
  - `RecoverySessionService` has a new `restore(session)` method.

- 9a92084: Security: an empty audience list no longer turns the audience check off. `lookupSessionFromJwt`, `refreshSession`, and `revokeByRefreshToken` refuse every token when `expectedAudience` is `[]`.

  **Default change:** `new AuthenticationSessionServiceOptions(issuer, audience, …)` throws when `audience` is `[]`, `''`, or a list with a blank entry, so the misconfiguration shows at startup.

- bca5c2a: Security: a refresh token no longer outlives its session. Its `exp` is the sooner of `refreshExpiresIn` and the session's `expiresAt`, and no token is issued for a session past its expiry (401).

  **Default change:** a client that reads the refresh token's `exp` sees an earlier one when the session is shorter than `refreshExpiresIn`. After extending a session with `updateSession(token, subject, expiration)`, issue new tokens: the refresh token already issued keeps the earlier expiry.

  The documented setup is corrected too: `expiresIn` is how long a sign-in lasts, and `accessTokenExpiresIn` is what keeps access tokens short.

### Patch Changes

- 6a66473: Security: one email, phone, or authenticator registration can no longer create two factors. Completion spends the registration before it creates the factor, as passkey registration already did, so concurrent completions create one factor and the others get a 404.

  If your repository's `createFactor` throws, the registration is already spent and the user starts a new one. It used to stay open for a retry.

- 78fc4f7: Remove dependencies the package never imported, so installs are smaller:

  - `authentication`: `arctic` and `zxcvbn-ts`. The password check uses the `@zxcvbn-ts/*` packages, which stay.
  - `fastify`: `@maroonedsoftware/appconfig`.
  - `koa`: `@maroonedsoftware/appconfig` and `luxon`.
  - `permissions`: `injectkit`.

  If your app imports one of these without declaring it, add it to your own dependencies. The likeliest case is `arctic`, which the OAuth 2.0 sign-in example uses.

- Updated dependencies [9993bdf]
- Updated dependencies [f18f2a0]
  - @maroonedsoftware/utilities@1.11.7

## 7.1.0

### Minor Changes

- 3e60eb7: Security: fixes to one-time codes, account recovery, session revocation, and federated sign-in.

  **One-time codes**

  - Completing an email or phone registration is limited to five wrong codes. It had no limit.
  - Attempts are counted before the code is checked, so parallel guesses no longer get past the limits, for email, phone, and authenticator codes.
  - Requesting a new code no longer resets the count. `maxAttemptsPerWindow` (20) and `attemptWindow` (1 hour) limit wrong codes per factor, or per address being registered, and answer 429 when exceeded. Magic links are exempt.
  - Only the code that was sent is accepted, not the ones for the neighbouring time steps.
  - Re-using a `registrationId` with a different address or method sends a new code instead of returning the old address's code.
  - An HOTP code is accepted once, including the one used to enrol. HOTP validation looks ahead of the counter and no longer behind it.

  **Account recovery**

  - `full_recovery` can no longer be completed with an email or phone code alone. `RecoveryAllowedPolicy` denies those channels with `full_recovery_requires_recovery_code` unless `recoveryAdminApproved` is set, and the orchestrator asks the policy when a channel is issued and verified. If you replaced the default policy, check `context.channel` in yours.

  **Sessions**

  - A rotation or update that overlaps `revokeAllForSubject` no longer leaves a working session behind. An overlapping rotation answers 401. Upgrade `@maroonedsoftware/cache` with this release, and if you wrote your own `CacheProvider`, make sure `update` does not create a missing entry.

  **Federated sign-in**

  - A deactivated OIDC or OAuth 2.0 factor no longer signs in, links, or steps up. It answers 401.
  - Linking an OAuth 2.0 identity that is on another account answers 409 instead of returning that account's sign-in.
  - A failed Client ID Metadata Document fetch is cached for `failureCacheTtl` (30 seconds), and concurrent requests for one document share a fetch. `https://localhost./` is refused like `https://localhost/`.

  New audit events: `email.registration.locked`, `phone.registration.locked`, `oauth2.link.rejected`. New reasons: `rate_limited` and `no_active_factor`.

### Patch Changes

- Updated dependencies [3e60eb7]
- Updated dependencies [4cf3e77]
  - @maroonedsoftware/cache@0.7.0

## 7.0.0

### Major Changes

- a8ded17: Authenticator and passkey setups can be bound to the session that starts them, and an id-less start no longer returns the open setup's secret to whoever asks.

  `registerAuthenticatorFactor` takes an optional fifth argument, `binding`, and `RegisterFidoFactorOptions` an optional `binding` field: an opaque string such as a digest of the session token, of which only the SHA-256 is cached. An actor still has one open setup of each kind. A call resumes it (`alreadyRegistered: true`, same secret or challenge) only when it carries the same binding, or, without a binding, when it names the setup by its own `registrationId` and the setup was started unbound. Any other call supersedes the open setup and issues a fresh secret or challenge. `createAuthenticatorFactorFromRegistration` and `createFidoFactorFromRegistration` take the binding as a new last argument and answer 400 with `{ binding: 'invalid binding' }` when a bound setup is completed without it or with another one, before the code or attestation is checked. Setups started without a binding, including ones cached by earlier releases, complete as before.

  **Breaking:** an id-less call without a binding (`registerAuthenticatorFactor(actorId, label)`, `registerFidoFactor(actorId, options)`) used to return the actor's open setup, TOTP seed or attestation challenge included, to any session on the account. It now always issues a fresh setup with `alreadyRegistered: false` and supersedes the open one. This is a major release rather than an opt-in because the old default handed one session's secret to another, and every caller of that path was exposed. To re-show the same QR code or reuse the same challenge on a repeat visit, pass a `binding` to both the start and the completion. There is no option to restore the old behaviour, and nothing needs to touch the library's internal per-actor cache key.

### Minor Changes

- 0d8d021: `createOrUpdateSession` takes an optional seventh argument, `{ rotate: true }`, that rotates an existing session instead of updating it in place. By default a factor proved on a live session is added to that session's current token, so any copy of the token gains it too (after enrolling an authenticator, say). With `rotate`, the factor and claims go onto a new session through `rotateSession`'s atomic take and successor claim, the old token stops working, and the new session is returned for the caller to issue tokens with `issueTokenForSession` as before. A session for another subject is refused with a 401 before anything is consumed. Without a live session it creates one, as before. Rotate as the last step of the request, after your own fallible database work: a rollback cannot undo the cache write. Existing calls are unchanged.
- ce25efb: `OAuth2FactorService.beginAuthorization` refuses a `redirectAfter` longer than `OAuth2FactorServiceOptions.maxRedirectAfterLength` with a 400 (`{ redirectAfter: 'must be at most N characters' }`), before any provider work or cache write, matching `OidcFactorService`. The value is cached with the state record for `stateExpiration` on every start, anonymous ones included, so it is now bounded. The new third constructor parameter defaults to 2048 characters.
- 1f4c3fc: `OidcFactorService.beginAuthorization` refuses a `redirectAfter` longer than `OidcFactorServiceOptions.maxRedirectAfterLength` with a 400 (`{ redirectAfter: 'must be at most N characters' }`), before any provider work or cache write. The value is cached with the state record for `stateExpiration` on every start, anonymous ones included, so it is now bounded. The new fourth constructor parameter defaults to 2048 characters, ample for an in-app path and query; raise or lower it there.

### Patch Changes

- 4278907: A pending authenticator or passkey setup can no longer be used across accounts. `createFidoFactorFromRegistration` now answers 400 with `{ actorId: 'invalid actor' }` when the actor completing a registration is not the one that started it, as `createAuthenticatorFactorFromRegistration` already did; before, one account could complete another account's pending passkey setup. `registerAuthenticatorFactor` and `registerFidoFactor` answer 400 with `{ registrationId: 'invalid registration' }` when the supplied `registrationId` names another actor's pending setup, instead of returning that setup's secret or challenge. Completing a setup now clears the actor's open-setup pointer only while it still names that setup, so a newer setup started in the meantime stays reachable.

## 6.11.0

### Minor Changes

- 77c2098: `rotateSession` takes an optional fifth argument, `factor`, and records it on the rotated session as `updateSession` would: an entry with the same `methodId` is re-stamped, anything else is added. The factor goes into the same write that creates the new session, so a step-up or an enrolment no longer needs a separate `updateSession` call after the rotation, which could fail after the old session was already gone and leave the person signed out. Existing calls are unchanged.

## 6.10.1

### Patch Changes

- 8153a7a: Pending authenticator and FIDO registrations are now bounded to one per account. Starting a new registration (for example by passing a new `registrationId` to `registerAuthenticatorFactor` or `registerFidoFactor`) deletes the account's previous pending registration instead of leaving it cached until it expires, so a caller that supplies a fresh id on every call no longer grows the cache. A superseded `registrationId` can no longer be completed and answers 404, like an expired one. Calling again with no id, or with the id of the registration still open, still returns that registration with `alreadyRegistered: true`.

  Pending authenticator registrations no longer cache the QR code PNG. `registerAuthenticatorFactor` rebuilds `qrCode` from the cached provisioning URI when it returns an open registration, so the return shape is unchanged. Registrations cached by earlier releases still read and complete.

## 6.10.0

### Minor Changes

- a2da287: `AuthenticationSessionService.revokeByRefreshToken(refreshToken, expectedAudience?)` ends a session from its refresh token, for a logout whose access token has already expired. It verifies the token like `refreshSession` but never claims or rotates its `jti`, revokes the token's session and every session rotated from it with reason `'logout'`, and marks the family revoked so the reuse grace cannot hand its tokens back. Only sessions of the token's own subject are touched. It never throws for a token it cannot act on: an expired, malformed, wrong-audience or already-revoked token returns `undefined` and changes nothing.

## 6.9.0

### Minor Changes

- 46a118f: An access token can now live for less than its session. `AuthenticationSessionServiceOptions` takes an optional sixth argument, `accessTokenExpiresIn`, used only where the access JWT is minted, so a 1-hour access token can sit on a 30-day session and 30-day refresh token and be renewed through `refreshSession`. Unset, access tokens keep living for `expiresIn` as before.

  `issueTokenForSession` takes an optional per-call access-token lifetime, for a holder that is handed only the access token and never refreshes, such as a time-boxed pass. A later `refreshSession` goes back to the configured lifetime.

- 90f4cbd: A step-up no longer extends a session. `rotateSession` and `updateSession` (and so `createOrUpdateSession` on a live session) keep the session's absolute `expiresAt` when no `expiration` is passed, where they used to reset it to now plus `expiresIn`, so re-verifying a factor 29 days into a 30-day session leaves one day, not thirty. The cache TTL is the time that is left, and a session already past its expiry is refused with a 401. Passing `expiration` still moves the expiry to now plus that lifetime, for a caller that wants a sliding session.

### Patch Changes

- Updated dependencies [e2ae37a]
  - @maroonedsoftware/encryption@0.6.0

## 6.8.1

### Patch Changes

- 81615ac: Correct the published AGENTS.md guides against the source: fix snippets that did not compile, remove exports that do not exist, add missing ones, and bring the dependency lines in line with each package.json. No runtime change.
- Updated dependencies [81615ac]
  - @maroonedsoftware/cache@0.6.1
  - @maroonedsoftware/errors@1.9.2
  - @maroonedsoftware/logger@1.1.10
  - @maroonedsoftware/policies@0.6.10
  - @maroonedsoftware/utilities@1.11.6
  - @maroonedsoftware/encryption@0.5.14

## 6.8.0

### Minor Changes

- 0345392: Add an optional `refreshReuseGrace` to `AuthenticationSessionServiceOptions`. Inside the window, a second presentation of a refresh token returns the pair the first exchange issued and records `session.refresh_reuse_within_grace` instead of revoking the family, so clients that refresh concurrently or retry a lost response (such as MCP hosts) no longer revoke their own session. Unset by default, which keeps every reuse revoking as before.

## 6.7.0

### Minor Changes

- 6993312: Consume the remaining single-use cache entries atomically with `CacheProvider.take`, so two concurrent requests can no longer both redeem one entry:

  - `OAuth2FactorService`: the state record and the pending `new-user` authorization.
  - `RecoveryChallengeService.redeem` and `RecoverySessionService.redeem`.
  - `AuthorizationCodeService.redeem` (already guarded by its consumed marker; the read and delete are now one call).
  - Password and FIDO registrations, and the phone, email and FIDO challenge verifications. These still check the code or credential first, so a wrong guess only costs an attempt. The `take` then decides which of two concurrent correct submissions wins. The loser gets a 404, or a 401 `invalid_credentials` for FIDO.

  `PkceProvider` gains `takeChallenge` and `takeVerifier`, which read and delete an entry in one step. Use them instead of `getVerifier` followed by `deleteVerifier`, which two concurrent token requests can both pass.

### Patch Changes

- ab5d46d: Consume single-use cache entries atomically in the OIDC and SAML factors. The OIDC state record, the SAML request record, the pending `new-user` authorization (`createFactorFromAuthorization`), and the authenticated exchange (`redeemAuthenticatedExchange`) are now read with `CacheProvider.take` instead of a `get` followed by a `delete`, so two concurrent requests can no longer both redeem the same entry. Requires a `CacheProvider` that implements `take` (Redis 6.2+ for `IoRedisCacheProvider`).
- 6d74f67: Track refresh-token families as a chain of successor links instead of a shared list. `rotateSession` now records the session it created under `auth_session_successor_{sessionToken}`, and theft revocation follows those links from the replayed token's session.

  The old family record (`auth_refresh_family_{familyId}`) was read, modified and rewritten on every token issue. So concurrent refreshes and rotations could drop a live session from it, and that session then survived a theft revocation. Its `jtis` list also grew on every issue and was never read. Nothing in the chain is rewritten.

  The successor link is claimed set-if-absent, so of two concurrent rotations of one session only one succeeds and the other gets a 401. A rotation that fails before it takes effect releases its claim and puts the old session back, unless the family was revoked meanwhile. So a transient error doesn't sign the user out, and the session can still be rotated afterwards. Family records written by earlier versions are still read until they expire. Theft revocation revokes the sessions they list and follows the chain from each one, so rotations made after the upgrade are covered too.

- 44cbc0e: A rotation that races a theft revocation can no longer outlive it. Revoking a refresh-token family now first sets `auth_refresh_family_revoked_{familyId}`. `rotateSession` checks for that marker after it has linked and written the new session, and if the marker is set, it deletes the new session and fails with a 401. Because the revocation writes the marker before walking the chain, and the rotation writes before checking, either the walk reaches the new session or the rotation sees the marker.
- a3205b1: `AuthenticationSessionService.rotateSession` now consumes the old session atomically with `CacheProvider.take` before it writes the replacement. Two concurrent rotations of one session (for example a double-submitted MFA step-up) previously both succeeded and left two live elevated sessions, only one of them tracked in the refresh-token family. Now the second rotation gets a 401.
- 9c62bf3: Document what apps must enforce around `SamlFactorService` and `OidcFactorService`.

  - New "Caller responsibilities" sections: bind the `requestId` (SAML) or `state` (OIDC) returned by `beginAuthorization` to the browser that started the flow and refuse a callback it did not start, check `result.actorId` against the current session on `linked` and `stepped-up` results, and allow-list `redirectAfter`, which is returned unvalidated.
  - `SamlProfile.subject` no longer claims to be stable per end-user: under the default `emailAddress` NameID format a reassigned mailbox inherits the old factor. The README recommends the `persistent` format.

- df15d43: Fix lost updates in the per-subject session index. It was a JSON array of session tokens that every `createSession`, `rotateSession`, `deleteSession` and `revokeAllForSubject` read, modified and rewrote, so two overlapping writes for one subject could drop a session from it. `getSessionsForSubject` then omitted that session and `revokeAllForSubject` (sign out everywhere, password reset, account recovery) left it alive.

  The index is now a cache set at `auth_subject_sessions_{subject}`, changed only by the atomic `CacheProvider.setAdd` and `setRemove`. Its expiry only ever grows, so it no longer shrinks to fit the most recently created session. Entries whose session has gone are pruned on read. The old `auth_session_subject_{subject}` list is still read, never written, until it expires, so sessions created before the upgrade stay visible to `revokeAllForSubject`.

  Requires a `CacheProvider` that implements the new set operations from `@maroonedsoftware/cache`.

- Updated dependencies [4500bab]
- Updated dependencies [691b176]
  - @maroonedsoftware/cache@0.6.0

## 6.6.0

### Minor Changes

- bafd84f: `@maroonedsoftware/saml`: SP-initiated SAML sign-in as an authentication factor. `SamlFactorService.beginAuthorization` builds an HTTP-Redirect AuthnRequest (with `ForceAuthn` for step-up and the provider's accepted `AuthnContextClassRef`s), and `completeAuthorization` validates the posted response and resolves `(provider, NameID)` to `signed-in`, `linked`, `new-user` or `stepped-up`, as the OIDC factor does. Every check is on and cannot be turned off: `InResponseTo` against a request the service issued (held in the cache), the assertion signature against the provider's certificates (several, for rotation) with SHA-1 refused, issuer, audience, destination and recipient, `NotBefore`/`NotOnOrAfter` within a configurable clock skew, and a replay store that accepts each assertion `ID` once until it expires. The `SamlProfile` carries the NameID, email, name, `authnContextClassRef`, `authnInstant` and `sessionIndex`. `SamlProviderConfig` gains `trustEmail` (the only way an asserted address can auto-link, since SAML has no `email_verified`) and `attributeNames`. Also `SamlFactorRepository`, `SamlActorEmailLookup`, the `auth.factor.saml.profile.allowed` policy, and the one-time authenticated exchange. The package now depends on `@maroonedsoftware/authentication`, `@maroonedsoftware/cache` and `@maroonedsoftware/policies`.

  `@maroonedsoftware/authentication`: `saml.*` audit events (the SAML counterparts of `oidc.*`) and the `unsolicited`, `assertion_invalid` and `assertion_replayed` failure reasons; `Factor` and `FactorRepository` are now exported from the package root.

## 6.5.0

### Minor Changes

- 42100e9: OIDC providers can vouch for their users' email addresses.

  - New `OidcProviderConfig.trustEmail?: (profile: OidcProfile) => boolean | Promise<boolean>`. When a provider sets it, `OidcFactorService.completeAuthorization` asks it, in place of `email_verified === true`, whether a new identity's address may auto-link to the account holding that email, and whether a matching account counts as an `emailConflict`. Useful for IdPs such as Entra ID that omit `email_verified`. A hook that throws fails the authorization.
  - `oidc.linked.auto` and `oidc.link.rejected` (`unverified_email`) audit records gain `emailTrust: 'provider' | 'email_verified'` (type `FederatedEmailTrust`), saying which rule decided.

  Providers without the hook behave exactly as before.

## 6.4.0

### Minor Changes

- d5d8c23: OIDC factor: per-request authorize parameters, authentication claims on the profile, and a `step-up` intent.

  - `OidcFactorService.beginAuthorization` takes optional `authorizeParams` (`login_hint`, `max_age`, `prompt`, `acr_values`), merged over the provider's configured `authorizeParams` for that request. Only those keys are forwarded, so a request cannot override `state`, `nonce`, PKCE, `redirect_uri`, or `scope`.
  - When the effective request carries `max_age`, it is kept with the state and enforced on the callback through openid-client's `maxAge` check: the id_token must carry an `auth_time` within the window.
  - `OidcProfile` gains `amr?: string[]`, `acr?: string`, and `authTime?: DateTime`, read from the merged id_token and userinfo claims.
  - New `intent: 'step-up'` (requires `actorId`). `completeAuthorization` answers the new `kind: 'stepped-up'` when the identity is a factor of that actor, without linking, creating, or updating anything, and throws a 403 otherwise. Audited as `oidc.stepped_up` and `oidc.step_up.rejected`.

  Existing callers are unaffected at runtime. A TypeScript `switch` on `result.kind` that asserts exhaustiveness needs a `'stepped-up'` case.

## 6.3.1

### Patch Changes

- b0c037e: Fix a race in the support-verification single-use check. The replay guard in `SupportVerificationCodeService.verifyCode` read the consumed marker and wrote it back as two separate cache operations, so two concurrent presentations of the same valid code could both observe the marker absent and both succeed. The check now claims the counter with a single atomic `cache.add` (set-if-absent), matching the TOTP and refresh-token guards elsewhere in the package, so exactly one presentation wins and the other is rejected as a replay.

## 6.3.0

### Minor Changes

- f5414a9: Add `SESSION_SCOPE_POLICY` (`auth.session.scope`), which requires a scope of a delegated session: the scopes an OAuth grant was consented to, or an API key's (with `*` as a wildcard). A person's own session carries neither and passes, since scopes only narrow what a delegate may do. `getSessionScopes(session)` reads them. OAuth scopes were previously advertised and echoed but never authorized on.

## 6.2.0

### Minor Changes

- ba6e34c: A consent can grant a scope of its own.

  `AuthorizationConsent` gains an optional `scope`: what the user granted, when a consent page lets them choose rather than simply allowing what the client asked for. RFC 6749 §3.3 lets the authorization server issue a different scope on the resource owner's instructions, so it may name any scope in `scopesSupported`, whatever was requested.

  - `approve` issues the code for the request as granted, so the grant, the session's `oauth` claim and the token response's `scope` all carry the user's choice.
  - A value outside `scopesSupported` is an HTTP 400, checked before the request is taken, so the request can still be answered with a corrected scope.
  - Each value is granted once, in the order given.
  - The `oauth.authorization.approved` audit event records the granted `scope`, plus `requestedScope` when the two differ.

  Omitting `scope` grants the request as asked, exactly as before.

## 6.1.0

### Minor Changes

- 9485c54: `ChainedAuthenticationHandler` now injects a `Logger` and logs once, at `debug`, when no handler in the chain accepts the credential. Chain members no longer need to log their own declines, which fire on every request that another member accepts. DI resolution is unchanged if `Logger` is registered; code that constructs the handler by hand must pass a logger as the second argument.

## 6.0.0

### Major Changes

- bb822a2: OIDC providers from a runtime source, sessions bound to an audience, and an OAuth 2.1 authorization server for MCP clients.

  **Breaking changes**

  - `OidcProviderRegistry` reads providers from an `OidcProviderSource` on every lookup, and its
    constructor takes the source: `new OidcProviderRegistry(source, logger)`.
    `OidcProviderRegistryConfig` now extends `OidcProviderSource` and stays the static default, so
    register it under the `OidcProviderSource` token. `getConfig`, `isPublicClient`, and
    `listProviders` are now async. Discovery is cached under a fingerprint of the issuer, client id,
    client secret, and `allowInsecureIssuer`, so a rotated secret rediscovers and a removed provider
    404s.
  - Every `OidcAuthorizationResult` carries `intent`. A `link` whose `(provider, subject)` belongs to
    another account now throws a 409 and records `oidc.link.rejected` with reason `subject_taken`.
    It no longer returns `signed-in` for the other account.
  - `lookupSessionFromJwt` refuses a refresh token presented as an access token, and records reason
    `refresh_token_presented`. Before this, a refresh token was accepted as an access token for its
    whole lifetime.
  - `SessionValidationFailureReason` and `FederatedLinkRejectedReason` gain members. An exhaustive
    switch over them needs the new cases.

  **Sessions carry an audience**

  - `createSession(..., device?, audience?)` binds every token the session issues to that audience.
    The audience is carried through the cache and across rotation.
  - `lookupSessionFromJwt(jwt, ignoreExpiration?, expectedAudience?)` and
    `refreshSession(token, expectedAudience?, guard?)` check the token's `aud` against the expected
    audience, or the configured one when none is given. A mismatch is a 401 with reason
    `audience_mismatch`, refused before the cache is read. A token issued for one resource is
    therefore refused by every route that does not ask for it.
  - `refreshSession`'s `guard` runs after the refresh token is claimed and before new tokens are
    minted. It binds a refresh to more than possession of the token.

  **OAuth 2.1 authorization server (`src/oauth/`)**

  - `OAuthAuthorizationServer` is a facade over the pieces below. It serves metadata, validates and
    stashes authorization requests for consent, approves or denies them, registers clients, and
    answers the token endpoint. The consuming app owns the routes and the consent page.
  - The authorization code grant with PKCE `S256` issues single-use 60-second codes, bound to the
    client, the exact `redirect_uri`, and the resource. Refresh tokens rotate and are bound to their
    client and grant. Every authorization response carries RFC 9207 `iss`.
  - Clients come from three places: an `OAuthClientRepository` you implement (pre-registered and
    dynamic clients), Dynamic Client Registration (RFC 7591, public clients that expire after disuse),
    and Client ID Metadata Documents (fetched without redirects, size-capped, and cached).
  - A code exchange mints an ordinary session for the consenting user. Its audience is the resource
    and it carries `claims.oauth`, which `getOAuthSessionClaim` reads. Grants are optional through
    `OAuthGrantRepository`.
  - RFC 8414 and RFC 9728 metadata builders, redirect URI rules (a loopback redirect matches on any
    port), `OAuthError` (an `HttpError` with `toBody()`), and six new `oauth.*` audit events.

## 5.1.0

### Minor Changes

- bf6a68e: Add `describeSession`, a display projection for a "your active sessions" list. It flattens the
  `SessionDevice` block and converts every Luxon `DateTime` to ISO 8601, which is what a wire contract
  wants and what both ServerKit consumers were each writing by hand in identical mappers.

  Two fields a list also wants are deliberately absent, because neither is the package's to know:
  whether a row is the caller's own session, which needs the token the request arrived with, and any
  application-specific claim such as an organisation.

  Unlike the audit payload, the projection carries no claims, so an application cannot leak one into a
  user-facing list by accident.

- 46cda6c: Carry device metadata on session audit events. `AuditSessionData` gains the same optional `device`
  block, filled from the session in `auditSessionData` — the single funnel feeding every session event
  that carries session detail, so `session.created`, `updated`, `rotated`, `refreshed` and both
  `revoked` paths gain it at once.

  This is the useful half. A revoke or a refresh arrives on a different request than the login, where
  the live context describes a different caller, so the origin has to come off the session rather than
  the request. That is precisely what both ServerKit consumers were using session claims to achieve.

  A session without a device produces an event without the block, rather than one carrying empty
  strings.

  The `AuditSessionData.claims` doc comment no longer explains the passthrough by pointing at that
  workaround. The passthrough stays, since an application may legitimately stamp other things on a
  session, but `device` is now the way to record where a session came from.

- 0075839: Add `SessionDevice` to `AuthenticationSession`: an optional `device` block recording the IP address,
  user agent, and a label for the request that established the session.

  A session recorded who and when but nothing about where from, so `getSessionsForSubject` returned a
  list a user could not tell apart. Both ServerKit consumers worked around it by stamping `loginIp` and
  `loginUserAgent` into session claims and digging them back out later.

  `normaliseSessionDevice` trims each field, drops blanks, and clamps the user agent to
  `MAX_USER_AGENT_LENGTH` (512, matching what both consumers already clamp to). Blank handling is the
  part that matters: both HTTP adapters set `userAgent` to an empty string when the header is absent,
  so without it every session would record an empty user agent rather than none.

  The IP is not validated. A correct IPv4/IPv6 validator is more surface than this earns, and the
  adapters already defer to the framework's own proxy handling. An application writing the value to a
  typed column — Postgres `inet` rejects malformed input — owns that check.

  The block is optional throughout, so sessions already in a live cache deserialise without it rather
  than failing. Nothing populates it yet; the write paths accept it in a following change.

- fa8d93e: Accept device metadata on the session write paths. `createSession`, `createOrUpdateSession`, and
  `rotateSession` each take an optional trailing `device`, normalised on the way in. Every parameter is
  trailing and optional, so no existing call changes.

  A rotation carries the original device forward unless the caller supplies a new one. A step-up
  happens on a live request, but the session's origin is where it began, which is the same reason
  claims carry forward across a rotation rather than being rebuilt. An application that genuinely wants
  to re-stamp passes the current request's context.

  An empty block normalises to nothing, and nothing means "not given", so a rotation cannot blank an
  existing device by passing an adapter's empty-string default.

  `createOrUpdateSession` only passes it on the create arm: updating a live session must not rewrite
  where that session began.

  `ApiKeyService.authenticate` leaves it unset deliberately. A machine credential has no device, and
  inventing one would put a misleading row in a user's session list.

## 5.0.0

### Major Changes

- a0f814a: **Breaking:** `AuthenticationSessionHooks` is removed, along with the fifth `hooks` argument to
  `AuthenticationSessionServiceOptions`. Bind an `AuditSink` instead.

  The hooks existed to observe the session lifecycle, and the audit sink does that better: it covers
  the whole package rather than sessions alone, carries a common envelope on every event, and
  attributes an `actorId` on validation failures where the hook passed only a token. Migration is
  mechanical:

  | Hook                     | Event                                                           |
  | ------------------------ | --------------------------------------------------------------- |
  | `onSessionCreated`       | `session.created`                                               |
  | `onSessionRefreshed`     | `session.refreshed` (`data.previousJti`)                        |
  | `onSessionRevoked`       | `session.revoked` (`data.reason`)                               |
  | `onValidationFailed`     | `session.validation_failed` (`data.reason`), now with `actorId` |
  | `onRefreshReuseDetected` | `session.refresh_reuse_detected`                                |

  Two things improve in the move. A rotation is one `session.rotated` event naming both tokens rather
  than an uncorrelated `onSessionCreated` and `onSessionRevoked` pair, and `revokeAllForSubject` emits
  a `session.revoked_all` carrying the count that no hook ever saw.

  Session events also carry the session's `claims` whole, so an application that stamps request detail
  at login can still recover it on a revoke that happens on a different request.

  `AuthenticationSessionService` also drops its `Logger` constructor parameter, which `runHook` was
  the only consumer of. Applications resolving the service through dependency injection are
  unaffected. Anything constructing it by hand should remove the fourth argument; because
  `AuditRecorder` moves into that position, passing the old argument list is a type error rather than
  a silent mis-binding.

  `RecoveryOrchestratorHooks` is **not** affected. It is behavioural rather than observational —
  `onRebindMfaFactor` is where an application mutates the factor, and a throw there must abort the
  recovery.

  Adds the seam this replaces it with: `AuditSink`, `AuditRecorder`, and the event contract. Services
  take the recorder as a defaulted trailing constructor parameter, so an unbound sink is a working
  no-op. A sink failure is swallowed and logged as `audit.sink_failed` by default, so an audit store
  outage cannot become a login outage — alert on that event or the outage is invisible.
  `AuditOptions.strict` inverts it for deployments where an action that could not be recorded must not
  proceed.

### Minor Changes

- 182ea35: Emit audit events for the email, phone, and authenticator factors: challenge issue, verification,
  failure, lockout, and factor creation and removal.

  An email or phone challenge verification is a login in its own right, not merely an address
  confirmation, so those events are categorised as such. A challenge abandoned after too many wrong
  codes gets its own event rather than another failure, because the challenge is destroyed rather than
  merely refused and the rate is worth alerting on.

  `authenticator.validation.replayed` is separate from an invalid code. A correct-but-replayed code
  inside the drift window means someone observed a valid one, which is interception rather than a
  typo. Authenticator enrolment and removal are privilege changes rather than credential changes,
  since they move the assurance every future session can reach.

  A cross-method email probe is recorded under its real reason even though the caller is told "not
  found": the anti-probing response is for the client, not for the audit trail.

  No code, magic-link token, TOTP secret, provisioning URI, or QR code reaches an event, though all
  three of those last carry the secret and the services return them to their callers for delivery.

- 2ff613e: Emit audit events for FIDO2/WebAuthn, OpenID Connect, and OAuth 2.0, completing the audit surface.
  Every security-relevant operation in the package now reports itself.

  `oidc.linked.auto` and `oauth2.linked.auto` are the ones to watch. The package links a provider
  identity to a pre-existing local account on a verified-email match alone, so anyone who can get an
  identity provider to assert an address gains that account. Both are recorded with the provider, the
  subject, and the email so the join can be reviewed after the fact. The OAuth 2.0 case is weaker
  still, since a plain provider's verified claim is whatever its userinfo endpoint says with no
  id_token binding it.

  Two failures are alarms rather than user errors. `fido.verification.failed` with `missing_counter`
  means a stored credential has no replay counter, so the library would accept any value and replay
  protection is silently off. `oidc.authorization.failed` with `issuer_mismatch` is RFC 9207 mix-up
  detection: an attacker splicing one provider's response onto another provider's flow.

  No access token, refresh token, assertion blob, or public key reaches an event.

- 2344d46: Emit audit events for password verification, MFA orchestration, and account recovery. This is the
  largest previously silent surface in the package: none of these operations recorded anything.

  `password.verify.*` is the most important group, since it is where a login succeeds or fails. The
  rate-limit refusal is its own event rather than a failure reason, because a wrong password is one
  person mistyping while a burst of refusals is the lockout signal, and collapsing them hides that
  burst. A forced reset and a missing factor are likewise distinct from a wrong password.

  `mfa.challenge.skipped` records the gate deciding a second factor was not required. An auditor
  reviewing an incident needs to see that decision, not only the cases where MFA was demanded and
  satisfied. `mfa.failed` carries a reason that separates an ordinary rejected proof from the
  defence-in-depth trips, which mean a pre-check was bypassed.

  `recovery.initiated` without an `actorId` is a probe: the package deliberately issues a challenge
  for an unknown identifier so a caller cannot enumerate accounts, so a run of those events is someone
  testing addresses. `recovery.channel.rejected` names `sub_challenge_mismatch` specifically, which is
  a proof issued against one account presented on another's challenge.

  `recovery.sessions_not_revoked` fires when the orchestrator has no `AuthenticationSessionService`
  bound, which silently leaves every pre-recovery token working. That misconfiguration had no visible
  symptom before.

  No secret reaches an event: no password, hash, one-time code, or magic-link token. Events are
  emitted at the decision point rather than from a catch block, so a `failure` outcome always means a
  credential verdict and never an infrastructure fault.

- b4cfb8a: Emit audit events for the session lifecycle and for API keys, and deprecate `AuthenticationSessionHooks`.

  Session events cover creation, update, rotation, refresh, revocation, bulk revocation, family
  teardown, refresh-token replay, and validation failure. Two of them improve on what the hooks could
  report: `session.rotated` is a single event naming both tokens rather than the uncorrelated
  created/revoked pair, and `session.revoked_all` carries the count that no hook ever saw.

  `session.validation_failed` carries an `actorId` wherever the service knows one, which is every case
  except a JWT that never decoded. The hook passes only a token, so a consumer recording the failure
  has to look the session up again — a cache read that returns nothing in the common case where the
  session is already gone.

  API key events reuse the type names the service already logs, so an event and its log line read
  identically. `api_key.authenticated` is new: only rejections were visible before, so a machine
  login left no record.

  `AuthenticationSessionHooks` is deprecated in favour of `AuditSink`, which covers the whole package
  rather than sessions alone. Nothing breaks: every hook still fires, and removal is deferred to a
  later major. `RecoveryOrchestratorHooks` is not deprecated, because it is behavioural rather than
  observational — `onRebindMfaFactor` is where an application mutates the factor and a throw must
  abort recovery.

  Session events carry the session's `claims` whole, so an application that stamps request detail at
  login can recover it on a later revoke that happens on a different request.

## 4.34.0

### Minor Changes

- e60c8c2: Add the API key seam: `ApiKey` and its supporting types, the `ApiKeyRepository` contract, and the
  token codec (`formatApiKeyToken`, `parseApiKeyToken`, `hashApiKeyToken`, `apiKeyHint`).

  Tokens are GitHub-style, `{prefix}_{type}_{body}{checksum}`, where the body is 32 random bytes in
  base62 and the checksum is a CRC32 over everything before it. The checksum means a truncated or
  mistyped credential is rejected without a storage read, which matters because every bearer request
  reaches the API key handler when it sits in a `ChainedAuthenticationHandler`, and it lets secret
  scanners recognise a leaked key.

  Lookup is by SHA-256 of the whole token, so validation is one indexed read rather than a scan over
  every active hash. That is also why the hash is not Argon2id: a 32-byte random token cannot be
  guessed, so a memory-hard KDF on the hot path would buy nothing and cost a denial-of-service
  vector.

  `AuthenticationFactorMethod` gains `'apikey'` so a key-authenticated session records honestly how it
  was established, and so `excludeMethods: ['apikey']` on a step-up policy means something.

- d544318: Add `ApiKeyAuthenticationHandler` and the two policies that gate machine routes.

  The handler declines on scheme and prefix before doing any I/O, which is why it belongs first in a
  `ChainedAuthenticationHandler`: every JWT in a chained deployment reaches it, and none of them
  should cost a parse or a query. `ApiKeyServiceOptions.schemes` defaults to `['bearer']` for client
  compatibility and accepts `'apikey'` for applications that prefer `Authorization: ApiKey sk_…`,
  which the scheme map can dispatch directly without a chain.

  An API key session carries one factor, so `requirePolicy()`'s default MFA gate rejects it — a
  machine credential must not reach an MFA-gated route by accident. `API_KEY_SESSION_POLICY` gates a
  machine-only route and optionally checks a scope, denying with `WWW-Authenticate: Bearer
error="insufficient_scope"` so a client can tell a wrong key from a key lacking a permission.
  `MFA_SATISFIED_OR_API_KEY_POLICY` accepts either an MFA-satisfied person or a key, for a path that
  serves both. `getApiKeyClaim` is exported for applications writing their own rules.

  Scope enforcement lives in the policy rather than the service because what a scope permits is a
  property of the route, and the service does not know which route a key was presented to.

- a9bf137: Add `ApiKeyService`: issue, validate, rotate, and revoke machine credentials, plus the
  `'auth.api.key.allowed'` policy for gating the surface per actor.

  `validate` returns a discriminated result rather than throwing, because the `AuthenticationHandler`
  contract needs "not a valid credential" to be a value — a handler that throws stops the chain, so a
  bad API key would keep a JWT behind it from ever being tried. The checksum test runs before any
  I/O, so a JWT reaching this service costs no database round trip.

  `authenticate` mints an ad-hoc, unpersisted session with a random `sessionToken` and a single
  `{ method: 'apikey', kind: 'possession' }` factor. One factor fails the default MFA gate, which is
  intentional: a key cannot reach an MFA-gated route by accident.

  There is no validation cache, so `revoke` takes effect on the next request rather than at the end
  of a TTL. `lastUsedAt` writes are throttled through `cache.add` so a busy key does not turn every
  request into a database write, and a cache outage degrades to a skipped timestamp rather than a
  failed request.

  Note that nothing revokes a key when its owner is deleted: call `revokeAllForOwner` from your own
  block and delete flows.

## 4.33.0

### Minor Changes

- e1ef261: Make authenticator codes single-use. `AuthenticatorFactorService.validateFactor` previously never
  advanced an HOTP factor's stored counter, so an HOTP code stayed valid indefinitely, and had no
  replay guard for TOTP, so a code could be reused inside its drift window. HOTP factors now have
  their counter advanced past the step that matched, and consumed TOTP steps are claimed in cache
  with a set-if-absent write.

  **Breaking for repository implementers:** `AuthenticatorFactorRepository` gains a required
  `updateFactorCounter(actorId, factorId, counter)` method.

  Also adds `OtpProvider.validateWithCounter`, which validates a code and reports which counter or
  time step matched, and fixes a `RangeError` thrown out of `validate` when a submitted code was the
  right number of characters but a different number of bytes.

- 6a0c667: Revoke a user's existing sessions after a password reset or full recovery. Previously
  `RecoveryOrchestrator.completeRecovery` left prior authentication sessions working, and the caller
  had to enumerate and delete them; a caller who missed that step left tokens minted before the
  recovery valid.

  Adds `AuthenticationSessionService.revokeAllForSubject(subject, reason?)`, a new `'recovery'`
  member of `SessionRevocationReason`, and an optional `AuthenticationSessionService` constructor
  dependency on `RecoveryOrchestrator`. When it is bound, `resetPassword` and `fullRecovery` revoke
  the actor's sessions automatically; without it the previous behaviour is unchanged.

### Patch Changes

- 8a6163c: Make MFA completion atomic and check eligibility before the proof is spent.
  `MfaOrchestrator.completeMfa` previously verified the proof before checking it against the
  challenge's eligible list, so a proof aimed at a factor the challenge never offered still consumed
  the single-use sub-challenge behind it. It also ran `peek` then `redeem` non-atomically, so two
  concurrent completions for the same challenge could both succeed.

  The method (and an authenticator proof's `methodId`) is now checked up front, one completion runs
  at a time per challenge (a concurrent second call gets a 409, and the lock is released when a proof
  fails so the actor can retry), and `MfaChallengeService.redeem` treats the delete as the claim so
  only one caller wins.

- 7b77bae: Bind recovery channel proofs to the parent recovery challenge. `RecoveryOrchestrator.verifyChannel`
  now requires an email or phone proof to carry the `channelChallengeId` that `issueChannelChallenge`
  stitched onto the challenge, and requires the verified factor to appear in the challenge's
  `eligibleChannels`. Previously a sub-challenge issued against the caller's own factor could be
  redeemed against a recovery challenge bound to a different actor, minting that actor's recovery
  session with `resetPassword` granted.
- 18c6070: Mask recovery channel labels. `RecoveryOrchestrator.initiateRecovery` is reachable
  pre-authentication, and previously returned the account's full email addresses and phone numbers
  as `eligibleChannels[].label`, so anyone who knew one identifier could read the others. Labels are
  now masked with the new `maskEmail` and `maskPhone` helpers; the unmasked recipient is still
  returned by `issueChannelChallenge` for delivery.
- bec7f86: Compare magic-link tokens in constant time. `EmailFactorService` verified magic-link tokens with a
  plain `!==` while every other secret comparison in the package used `crypto.timingSafeEqual`.

  Adds a shared `timingSafeCompare` helper and routes both the email factor and the support
  verification service through it. The helper compares byte lengths rather than character counts, so
  a submitted value that is the right number of characters but a different number of bytes returns
  `false` instead of throwing a `RangeError`.

## 4.32.0

### Minor Changes

- 5061396: Give each email verification method its own pending-challenge slot, so an OTP and a magic link can
  be outstanding for the same factor at once.

  `EmailFactorService` cached the pending sign-in challenge under an `actorId_factorId` lookup key,
  which is what makes `issueEmailChallenge` idempotent. That key ignored the verification method, so
  a factor could only hold one pending challenge of either kind. An actor with a pending OTP who then
  asked for a magic link got the OTP challenge back with `alreadyIssued: true`, and the magic link
  email went out carrying a six digit code — and the reverse sent a link where a code was expected.

  The lookup key is now `actorId_factorId_verificationMethod`. Each method has its own slot, so
  `alreadyIssued` is answered per method, and redeeming or locking out a challenge under one method
  leaves the other method's pending challenge untouched.

  `verifyEmailChallenge(challengeId, code, method?)` takes an optional expected method and throws
  HTTP 404 `{ challengeId: 'not found' }` when the stored challenge was issued under the other one.
  The check runs before the factor lookup and the code check, so a cross-method probe neither
  consumes a verification attempt nor reveals whether the factor is active. Omitting `method` accepts
  either, as before. The email variants of `FactorChallengeProof` and `RecoveryProof` gained a
  matching optional `issueMethod` that `MfaOrchestrator` and `RecoveryOrchestrator` forward to it, so
  a route serving a single flow can state which method it expects.

  The cache key shape changed, so a challenge issued by the previous version is not found by the
  lookup that answers `alreadyIssued` and will be reissued once. It still verifies normally by
  challenge id.

## 4.31.0

### Minor Changes

- 892a28b: Add `ChainedAuthenticationHandler` and `AuthenticationHandlerChain`, so several handlers can share
  one `Authorization` scheme.

  `AuthenticationHandlerMap` holds exactly one handler per scheme, but a scheme can carry more than one
  kind of credential. `Bearer` is the case that matters: a session JWT for end users alongside a static
  token for a machine client such as an MCP server. Until now the two could not coexist, since both
  want the `'bearer'` slot.

  Register `ChainedAuthenticationHandler` for the scheme and list the real handlers in an
  `AuthenticationHandlerChain` (an injectkit array, so members are added by token with
  `useArray(…).push(…)` and registration order is try order):

  ```ts
  registry.register(AuthenticationHandlerChain).useArray(AuthenticationHandlerChain).push(McpAuthenticationHandler).push(JwtAuthenticationHandler);
  registry.register(ChainedAuthenticationHandler).useClass(ChainedAuthenticationHandler).asSingleton();
  registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('bearer', ChainedAuthenticationHandler);
  ```

  Handlers are tried in order and the first session that is not `invalidAuthenticationSession` wins.
  This relies on the contract every bundled handler already follows: decline by returning the sentinel,
  throw only for misconfiguration. A sentinel moves to the next handler; a throw stops the chain and
  propagates, so an operator error is not swallowed by the next handler declining.

- b2c37da: Export `MFA_SATISFIED_POLICY` (`'auth.session.mfa.satisfied'`) from
  `@maroonedsoftware/authentication`, and use it as the `requirePolicy()` default in
  `@maroonedsoftware/koa` and `@maroonedsoftware/fastify` instead of the private literal each package
  declared for itself.

  The default gate is unchanged; only its source moved. What changes is that code mirroring the HTTP
  default from off the route path — a background job, or a `@maroonedsoftware/mcp` tool enforcing the
  same rule its route does — can reference the constant rather than carrying a copy of the string that
  silently diverges if the default ever changes.

  `MFA_SATISFIED_POLICY` is the only one of the eleven bundled policy names exported this way, because
  it is the only one that is a default rather than an explicit choice at the call site. The others stay
  literals.

## 4.30.11

### Patch Changes

- Updated dependencies [97a75be]
  - @maroonedsoftware/errors@1.9.1
  - @maroonedsoftware/encryption@0.5.13
  - @maroonedsoftware/policies@0.6.9

## 4.30.10

### Patch Changes

- d0264f8: Fix handler-map wiring examples to use `useMap` instead of resolving handlers from a container that
  does not exist yet.

  The examples built each map eagerly — `map.set('key', container.get(Handler))` followed by
  `registry.register(Map).useValue(map)` — which reads as if a built container were available inside
  the composition root, before `build()` has been called. They now use injectkit's `useMap`, which
  takes handler _tokens_ and resolves them when the container is built:

  ```ts
  registry.register(SearchDocsTool).useClass(SearchDocsTool).asSingleton();
  registry.register(McpToolHandlerMap).useMap(McpToolHandlerMap).set('search_docs', SearchDocsTool);
  ```

  The examples now also register each handler class explicitly. Auto-registration of `@Injectable()`
  classes is off by default, so omitting that step fails the build with
  `Missing dependencies for <Map>: <Handler>` — a step the old `container.get` form hid.

  Also corrects `.useMap()` to `.useMap(MapClass)` and `.add(key, token)` to `.set(key, token)` in the
  `koa` and `authentication` examples, switches the `PolicyRegistryMap` example to `useFactory` (it
  maps to policy _tokens_, so `useMap` does not apply), and lowercases the `AuthenticationHandlerMap`
  key in koa's example, since the scheme handler lowercases before lookup and `'Bearer'` never matched.

  Docs only, no runtime change.

## 4.30.9

### Patch Changes

- Updated dependencies [8557da7]
  - @maroonedsoftware/policies@0.6.8

## 4.30.8

### Patch Changes

- 7587006: Update runtime dependency ranges across the workspace (injectkit ^1.7.1, zod ^4.5.4, deepmerge-ts ^8, raw-body ^4, qs ^6.16, kysely ^0.29.5, pg ^8.23, @modelcontextprotocol/sdk ^1.30, @fastify/busboy ^3.2.2, and related minors).
- Updated dependencies [7587006]
- Updated dependencies [7587006]
  - @maroonedsoftware/cache@0.5.0
  - @maroonedsoftware/encryption@0.5.12
  - @maroonedsoftware/logger@1.1.9
  - @maroonedsoftware/policies@0.6.7

## 4.30.7

### Patch Changes

- Updated dependencies [e2e968d]
  - @maroonedsoftware/errors@1.9.0
  - @maroonedsoftware/encryption@0.5.11
  - @maroonedsoftware/policies@0.6.6

## 4.30.6

### Patch Changes

- be035ce: Ship the MIT LICENSE file in the published package tarball, and link to it from the README.
- Updated dependencies [be035ce]
  - @maroonedsoftware/cache@0.4.5
  - @maroonedsoftware/encryption@0.5.10
  - @maroonedsoftware/errors@1.8.5
  - @maroonedsoftware/logger@1.1.8
  - @maroonedsoftware/policies@0.6.5
  - @maroonedsoftware/utilities@1.11.5

## 4.30.5

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/cache@0.4.4
  - @maroonedsoftware/encryption@0.5.9
  - @maroonedsoftware/errors@1.8.4
  - @maroonedsoftware/logger@1.1.7
  - @maroonedsoftware/policies@0.6.4
  - @maroonedsoftware/utilities@1.11.4

## 4.30.4

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/cache@0.4.3
  - @maroonedsoftware/encryption@0.5.8
  - @maroonedsoftware/errors@1.8.3
  - @maroonedsoftware/logger@1.1.6
  - @maroonedsoftware/policies@0.6.3
  - @maroonedsoftware/utilities@1.11.3

## 4.30.3

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/cache@0.4.2
  - @maroonedsoftware/encryption@0.5.7
  - @maroonedsoftware/errors@1.8.2
  - @maroonedsoftware/logger@1.1.5
  - @maroonedsoftware/policies@0.6.2
  - @maroonedsoftware/utilities@1.11.2

## 4.30.2

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies [2a2bcf4]
- Updated dependencies
  - @maroonedsoftware/cache@0.4.1
  - @maroonedsoftware/encryption@0.5.6
  - @maroonedsoftware/errors@1.8.1
  - @maroonedsoftware/logger@1.1.4
  - @maroonedsoftware/policies@0.6.1
  - @maroonedsoftware/utilities@1.11.1

## 4.30.1

### Patch Changes

- Updated dependencies [b7e1163]
  - @maroonedsoftware/policies@0.6.0

## 4.30.0

### Minor Changes

- c8b0db5: Verify the JWT `aud` (audience) claim on incoming tokens.

  The package signed an `aud` claim on issued tokens but never asserted it on the way in, so a token minted for a different audience (with the same issuer and signing key) was accepted for both access and refresh flows. `JwtProvider.decode` now takes an optional trailing `audience` parameter that it passes to `jsonwebtoken.verify`, and `AuthenticationSessionService` threads the audience configured on `AuthenticationSessionServiceOptions` into both `lookupSessionFromJwt` (access-token validation) and `refreshSession` (refresh-token validation). A token whose `aud` does not match the configured audience is now rejected with a 401.

  Fully backward-compatible: `audience` is optional and defaults to not-checking, so deployments that never configured an audience keep working unchanged. RS256 algorithm pinning and existing issuer/expiry behavior are preserved. Consumers that already pass an `audience` to `AuthenticationSessionServiceOptions` gain enforcement automatically with no code change.

## 4.29.1

### Patch Changes

- Updated dependencies [de7fef3]
  - @maroonedsoftware/cache@0.4.0

## 4.29.0

### Minor Changes

- dfe5304: Security and robustness hardening across the workspace.

  - **appconfig**: reject `__proto__`/`constructor`/`prototype` key segments in `nestKeys` (prototype-pollution guard), isolate config-change listener errors so one throwing listener can't abort a reload, replace arrays on deep-merge (last-wins) instead of concatenating, and make secret/env resolver prefixes non-greedy and always global.
  - **authentication**: atomically claim the refresh-token `jti` (via the new `CacheProvider.add`) to close a refresh-reuse race, pin JWT verification to `RS256`, bound failed OTP/code attempts on the authenticator/email/phone factors (new `maxValidationAttempts`/`maxVerificationAttempts` options, HTTP 429 when exceeded), and split Basic credentials on the first colon only.
  - **cache**: add `CacheProvider.add` (atomic set-if-absent claim primitive) and make `update` apply `XX` so an expired key is not resurrected without a TTL.
  - **discord/slack/telegram/whatsapp**: add a per-request `requestTimeoutMs` (default 10s), redact secret tokens from REST-client logs, and neutralize `@everyone`/`@here`/broadcast mentions in outgoing text. Discord additionally acks multi-reply interactions out of band.
  - **koa**: reject `origin: '*'` combined with `credentials: true`, honor an inbound `X-Request-Id`, bound the binary parser body (new `BinaryParserOptions`, 20MB default, HTTP 413), and resolve wildcard media-type registrations (e.g. `application/*+json`).
  - **multipart**: bound field/parts counts by default (`MAX_FIELDS`/`MAX_PARTS`) so a field flood cannot exhaust memory.
  - **errors**: map Postgres foreign-key violations (23503) to HTTP 409 Conflict instead of 404.
  - **scim**: enforce `userName` required and unique on user PATCH (400/409).
  - **permissions-dsl**: reject reserved namespace names (JS keywords, permission builders, the `model` export) that would otherwise generate uncompilable output.
  - **utilities**: accept UUID versions 6/7/8 in `isUuid`.
  - **storage**: write files atomically (temp file + rename) so a mid-write crash can't leave a truncated file readable as complete.
  - **jobbroker**: reject the pg-boss work handler when a job in the batch fails so retry/dead-letter policies actually apply.
  - **johnny5**: strip dotenv inline comments on unquoted values without corrupting quoted ones.
  - **zod**: fall back to a stable message for issue codes that carry none.

### Patch Changes

- Updated dependencies [dfe5304]
- Updated dependencies [dfe5304]
  - @maroonedsoftware/encryption@0.5.5
  - @maroonedsoftware/logger@1.1.3
  - @maroonedsoftware/policies@0.5.3
  - @maroonedsoftware/cache@0.3.0
  - @maroonedsoftware/errors@1.8.0
  - @maroonedsoftware/utilities@1.11.0

## 4.28.3

### Patch Changes

- Updated dependencies [b00d9b4]
  - @maroonedsoftware/errors@1.7.1
  - @maroonedsoftware/cache@0.2.2
  - @maroonedsoftware/encryption@0.5.4
  - @maroonedsoftware/policies@0.5.2

## 4.28.2

### Patch Changes

- b759188: Bump shared runtime dependencies: `injectkit` to `^1.6.0` across packages, plus package-specific bumps to `zxcvbn-ts` (authentication), `@slack/web-api` (slack), `mime-types` (storage), and `prettier` (permissions-dsl).
- Updated dependencies [b759188]
  - @maroonedsoftware/cache@0.2.1
  - @maroonedsoftware/encryption@0.5.3
  - @maroonedsoftware/logger@1.1.2
  - @maroonedsoftware/policies@0.5.1

## 4.28.1

### Patch Changes

- Updated dependencies [5aa38f5]
  - @maroonedsoftware/cache@0.2.0

## 4.28.0

### Minor Changes

- 3422e87: Replace native JS `Date` with Luxon `DateTime` throughout, per the repo's date/time convention. Native `Date` now appears only at true interop boundaries (e.g. converting a third-party adapter's `Date` with `DateTime.fromJSDate`).

  **Breaking — `@maroonedsoftware/authentication`:** OAuth 2.0 / OIDC token and factor types now use `DateTime` instead of `Date`:
  - `OAuth2Tokens.expiresAt` is now `DateTime | undefined`. Adapters implementing `OAuth2ProviderClient` must convert at the boundary — e.g. `DateTime.fromJSDate(arcticTokens.accessTokenExpiresAt())`.
  - `OAuth2FactorValue.refreshTokenExpiresAt`, `OidcFactorValue.refreshTokenExpiresAt`, and the `updateRefreshToken(...)` `refreshTokenExpiresAt` argument are now `DateTime` (optional; omit for a non-expiring refresh token, where the type was previously `Date | null`). Repository implementations that persist to a `timestamptz` column should call `.toJSDate()` on write and `DateTime.fromJSDate(...)` on read.
  - `OAuth2FactorService.refreshAccessToken(...)` now resolves `expiresAt?: DateTime` (was `Date | null`).

  **Breaking — `@maroonedsoftware/johnny5`:** `DaemonStatus.startedAt` is now a `DateTime` (was `Date`). The on-disk pid record is unchanged (still an ISO string).

  `@maroonedsoftware/encryption`, `@maroonedsoftware/koa`, and `@maroonedsoftware/slack` change only internal time computations (KMS decrypt-audit timestamp, rate-limit reset header, Slack signature default `now`); no public API change. `luxon` is added as a runtime dependency to `encryption`, `johnny5`, and `koa`.

### Patch Changes

- Updated dependencies [3422e87]
- Updated dependencies [3422e87]
  - @maroonedsoftware/encryption@0.5.2
  - @maroonedsoftware/policies@0.5.0

## 4.27.2

### Patch Changes

- Updated dependencies [d5ccf3c]
  - @maroonedsoftware/utilities@1.10.0
  - @maroonedsoftware/cache@0.1.9

## 4.27.1

### Patch Changes

- Updated dependencies [7503069]
  - @maroonedsoftware/utilities@1.9.0
  - @maroonedsoftware/cache@0.1.8

## 4.27.0

### Minor Changes

- de017e6: `OidcFactorRepository.updatePicture` is now a required method. It was previously optional (`updatePicture?`), so repositories could opt out by omitting it. Implementations that do not define `updatePicture` will no longer type-check — add the method (and a backing `picture` column) to your `OidcFactorRepository` implementation.

## 4.26.0

### Minor Changes

- b9f1766: Persist the SSO profile `picture` on OIDC and OAuth2 factors. `OidcFactorValue`/`OAuth2FactorValue` gain an optional `picture?` field that's stored on `createFactor`, and the factor repositories gain an optional `updatePicture?(factorId, picture)` method called on re-auth when the provider reports a changed avatar (mirroring `updateEmail`). Non-breaking: repositories opt in by implementing `updatePicture` and adding a `picture` column; the re-auth update no-ops otherwise.

## 4.25.0

### Minor Changes

- 3459c07: Add `OidcFactorService.stashAuthenticatedExchange` / `redeemAuthenticatedExchange` for post-completion handoffs (e.g. OIDC + MFA gates), so consumers don't need to invent their own cache key and serialization. The stash carries `{ actorId, factorId, isNewUser? }` under a one-time `exchangeId` with a 2-minute TTL by default (configurable via the new `authenticatedExchangeExpiration` option). Mirrors the single-use redeem semantics of `MfaChallengeService.redeem`.

  Add `kind: AuthenticationFactorKind` to `MfaEligibleFactor` and thread it through `MfaChallengeService.serialize/deserialize`. SPAs can now filter against step-up `acceptableKinds` / `excludeKinds` hints without re-joining against enrolled factors, and `DefaultMfaRequiredPolicy` preserves `kind` on the eligible list rather than stripping it. `AuthMfaRequiredPolicyFactor` is now a structural alias for `MfaEligibleFactor`. The wire format keeps `kind` optional on read and defaults missing values to `'possession'` so in-flight challenges from the prior version still deserialize across the upgrade.

## 4.24.0

### Minor Changes

- 700284a: Extract `getRedirectHtml` from `EmailFactorService` into a new standalone `HtmlRedirectProvider`. Use it anywhere you want to land the browser somewhere after a non-idempotent side effect without exposing the destination to a crawler — the email magic link flow, an OIDC `completeAuthorization` handler, etc.

  **Breaking change.** `EmailFactorService.getRedirectHtml` is removed. Replace `emailFactors.getRedirectHtml(url)` with `htmlRedirect.getRedirectHtml(url)` where `htmlRedirect` is an injected `HtmlRedirectProvider`:

  ```typescript
  import { HtmlRedirectProvider } from '@maroonedsoftware/authentication';
  registry.register(HtmlRedirectProvider).useClass(HtmlRedirectProvider).asSingleton();

  const { html, nonce } = container.get(HtmlRedirectProvider).getRedirectHtml(new URL('https://app.example.com/welcome'));
  ```

  Behavior, return shape, and error semantics are unchanged.

## 4.23.0

### Minor Changes

- cc1164e: Add `OidcProviderConfig.allowInsecureIssuer` to permit `http://` issuer URLs against a local IdP (docker-compose Keycloak, etc.) by wiring `openid-client`'s `allowInsecureRequests` execute hook into discovery. A warning is logged whenever the flag is enabled — including on `https://` issuers where it has no effect — so it doesn't get left on by accident. Do not enable in production.

  `OidcProviderRegistry` now also takes a `Logger` as its second constructor argument (used for the warning above). DI users with a `Logger` registered are unaffected; consumers constructing the registry directly need to pass one.

## 4.22.2

### Patch Changes

- 09f3f3b: `DefaultMfaRequiredPolicy` now excludes `oidc` factors from the MFA second-factor list regardless of the primary method. Federated sign-in is opaque about its own MFA and a second IdP account is typically controlled by the same user, so it shouldn't count as an independent factor. Previously, an `oidc` factor could surface as eligible whenever the primary used a different method (e.g. password).

## 4.22.1

### Patch Changes

- Updated dependencies [d494e15]
  - @maroonedsoftware/utilities@1.8.0
  - @maroonedsoftware/cache@0.1.7

## 4.22.0

### Minor Changes

- 7629ec6: Narrow `OtpOptions.algorithm` from `string` to the union `'sha1' | 'sha256' | 'sha512'` and lowercase the default in `OtpProvider`, `AuthenticatorFactorServiceOptions.defaults`, and `SupportVerificationCodeServiceOptions.defaults`. `OtpProvider.generateURI` still emits the uppercase algorithm in the otpauth URI per spec, so existing provisioned secrets and authenticator apps are unaffected at runtime. Callers passing uppercase string literals (`'SHA1'`, `'SHA256'`, `'SHA512'`) must lowercase them.

## 4.21.2

### Patch Changes

- a167ee3: Bump runtime dependencies (notably `injectkit` to 1.4.1) and relax the pgboss job registration type guard so it accepts the updated `Identifier` shape.
- Updated dependencies [a167ee3]
  - @maroonedsoftware/cache@0.1.6
  - @maroonedsoftware/encryption@0.5.1
  - @maroonedsoftware/logger@1.1.1
  - @maroonedsoftware/policies@0.4.2

## 4.21.1

### Patch Changes

- db65060: Fix `AuthenticationSessionService.lookupSessionFromJwt` to compare the session subject against the JWT `sub` claim instead of a non-existent `subject` field. The previous check always treated the JWT subject as `undefined`, so a token whose session existed in cache would pass validation regardless of which subject it was actually issued for.

## 4.21.0

### Minor Changes

- 108c1d4: Cross-package security and correctness audit.
  - **authentication**: `JwtAuthenticationIssuer.parse` now receives both the raw `token` and the decoded `payload` (was just `payload`) — implementations **must** verify the signature against trusted key material because the payload is unverified. `JwtProvider` accepts an optional `pemPublicKey` and now verifies tokens with the public key (derived from the private PEM when not supplied) so verification paths never have to hold the signing key. `updateSession` resets `expiresAt` to `now + expiration` (absolute) instead of stacking it on top of the existing expiry — a chatty client can no longer extend a session past its configured lifetime. FIDO assertion verification rejects factors that are missing their replay counter instead of silently degrading to "no counter check". Magic-link redirect HTML now embeds the URL via `JSON.stringify` so the assignment string cannot be escaped. Authorization-header parsing splits on the first space only, preserving multi-token credentials such as `Digest username="…", nonce="…"`.
  - **encryption**: `EncryptionProvider.createKey` is now `async` and derives keys with **Argon2id** (the OWASP-recommended memory-hard KDF, shared with `Argon2idPasswordHashProvider` via the new `ARGON2ID_DEFAULTS` export) instead of PBKDF2-HMAC-SHA512 at 65 535 iterations. Callers must `await` and any keys previously derived from a passphrase will no longer match — re-derive and re-encrypt. The per-id lock chain inside `InMemoryKmsProvider` was rewritten with `async`/`await`, fixing a `prev.then(fn, fn)` bug that broke serialisation when a queued operation rejected. Removed an unreachable `KeyRetiredError` guard on the encrypt path. `kms/in-memory.kms.provider.ts` renamed to `kms/in.memory.kms.provider.ts` to match the project's dot-separated filename convention — deep imports must update the path.
  - **errors**: The `@OnError` decorator now **rethrows** the original error after invoking the handler. Handlers that map errors continue to work (they throw their replacement, which short-circuits the rethrow); handlers that only logged and swallowed will start propagating errors. `isPostgresError` is stricter — it requires `code` to be a string in the 5-character SQLSTATE shape, so generic Node errors (`ENOENT`, axios errors with a `code`, etc.) are no longer mis-routed through the Postgres mapper.
  - **appconfig**: `AppConfigProviderGcpSecrets.getSecret` now throws a `ServerkitError` (with the original error attached as `cause` and `secretId` / `projectId` in `internalDetails`) when Secret Manager rejects, instead of silently substituting `''` and booting the service with empty passwords / API keys. `canParse` resets the regex's `lastIndex` before testing, fixing a stateful-`/g`-flag bug that returned `false` for matching strings on subsequent calls. `AppConfigBuilder.build()` now returns an empty config when no sources are registered instead of crashing on `deepmerge()` of zero arguments. Added a workspace dependency on `@maroonedsoftware/errors`.
  - **jobbroker**: `PgBossJobRunner` now `await`s `pgboss.work(...)` and wraps the per-batch job execution in `Promise.allSettled`, so pg-boss no longer marks a batch complete before the jobs have actually finished. Each job in a batch now resolves its own `Job` instance from the DI container, matching the documented "resolved for each execution" contract.
  - **koa**: `requireSignature` middleware compares HMAC digests with `crypto.timingSafeEqual` (with a length guard for missing/short signatures) instead of `!==`, removing a timing-attack vector on webhook signatures.
  - **scim**: `ScimUserService` and `ScimGroupService` use Luxon `DateTime.utc().toISO()` for `meta.created` / `meta.lastModified` instead of native `Date#toISOString()`, matching the project-wide Luxon convention.

### Patch Changes

- Updated dependencies [108c1d4]
  - @maroonedsoftware/encryption@0.5.0
  - @maroonedsoftware/errors@1.7.0
  - @maroonedsoftware/cache@0.1.5
  - @maroonedsoftware/policies@0.4.1

## 4.20.0

### Minor Changes

- 8232ee3: Add session-level refresh tokens with rotation + theft detection, a session
  rotation primitive for privilege changes, and a lifecycle-hooks API on
  `AuthenticationSessionService`. No consumers exist yet, so the additive
  contract change on `issueTokenForSession()` (which now also returns a
  `refreshToken`) is shipped as a minor.
  - `AuthenticationSessionService` now mints a `familyId` per session at
    `createSession`. `issueTokenForSession` returns `{ accessToken, refreshToken }`
    where the refresh token is a single-use JWT carrying `kind: 'refresh'`,
    `jti`, `familyId`, and `sessionToken` claims. The `jti` is registered in the
    family blob (`auth_refresh_family_{familyId}`) so it can be rotated/revoked.
  - New `refreshSession(refreshToken)` method rotates the `jti`, marks the
    previous `jti` consumed (`auth_refresh_consumed_{jti}` sentinel with TTL =
    `max(remaining-token-lifetime, 60s)`), and returns a fresh token pair.
    Presenting an already-consumed `jti` is treated as theft: every session in
    the family is revoked, the family entry is deleted, and
    `onRefreshReuseDetected` fires.
  - New `rotateSession(sessionToken, claimOverrides?)` method mints a new
    `sessionToken`, carries the `familyId` forward, merges `claimOverrides` into
    the session claims, deletes the old session, and returns a fresh
    access/refresh pair. Use this for MFA step-up or other privilege changes
    instead of `updateSession`, which still mutates in place.
  - `AuthenticationSessionServiceOptions` gains two new constructor parameters:
    `refreshExpiresIn` (defaults to 30 days, used for refresh-token JWT lifetime
    and family-blob TTL — TTL is refreshed on every rotation) and `hooks`
    (`AuthenticationSessionHooks`) supporting `onSessionCreated`,
    `onSessionRefreshed`, `onSessionRevoked` (with discriminated
    `reason: 'logout' | 'rotate' | 'theft' | 'expiry'`), `onValidationFailed`,
    and `onRefreshReuseDetected`. Hooks fire after the cache write/delete commits,
    run sequentially, are awaited, and have errors logged but never propagated.
  - `AuthenticationSessionService` constructor gains a `Logger` parameter so hook
    failures can be reported. This is wired through DI; consumers that register
    the service in their container picked up automatically.
  - The OAuth2 factor's upstream-provider refresh-token path is unchanged and
    independent of this new session-level mechanism.

## 4.19.0

### Minor Changes

- b506f37: Replace `requireSecurity` with a policy-driven `requirePolicy` middleware,
  and let policies attach HTTP headers to their denial results.

  ### `@maroonedsoftware/policies`
  - `PolicyResultDenied` gains an optional `headers?: Record<string, string>`
    field, forwarded to `HttpError.withHeaders` by `BasePolicyService.assert`.
  - `Policy.deny(...)` and `Policy.denyStepUp(...)` now return a
    `PolicyDenialBuilder` (still assignable to `PolicyResultDenied`) with a
    fluent `.withHeaders(headers)` setter:

    ```ts
    return this.deny('mfa_required').withHeaders({ 'WWW-Authenticate': 'Bearer error="mfa_required"' });
    ```

    Use for `WWW-Authenticate` on auth/MFA policies, `Retry-After` on
    rate-limit policies, etc.

  ### `@maroonedsoftware/authentication`
  - **New `DefaultMfaSatisfiedPolicy`** (`'auth.session.mfa.satisfied'`).
    Gate-style rule consulted by koa's new `requirePolicy()`: allows when the
    session has at least two factors and at least one is not of
    `kind: 'knowledge'`. Denies with
    `WWW-Authenticate: Bearer error="mfa_required"`. Distinct from
    `'auth.session.mfa.required'` — that policy answers "primary just
    succeeded, is a different secondary required?" during the orchestrator
    handoff; this one answers "is this session as-it-stands MFA-satisfied?"
    for route gating. Subclass to grant MFA credit to single-factor sessions
    whose underlying method delegates MFA elsewhere (e.g. `oidc` from an IdP
    that enforces 2FA upstream).
  - The existing default policies — `DefaultMfaRequiredPolicy`,
    `DefaultRecentFactorPolicy`, `DefaultAssuranceLevelPolicy` — now attach
    `WWW-Authenticate` headers on deny (`mfa_required`, `step_up_required`,
    `aal1_required` / `aal2_required` respectively) so SPAs can detect
    re-auth-required responses the same way they detect 401s.
  - `AuthenticationPolicyMappings` and `AuthenticationPolicyContexts` gain
    the new `'auth.session.mfa.satisfied'` entry.

  ### `@maroonedsoftware/koa`
  - **Breaking:** `requireSecurity` is removed.
  - **New `requirePolicy(options?)`** router middleware. Validates the
    session, then resolves `PolicyService` from `ctx.container` and calls
    `policyService.assert(options.policy ?? 'auth.session.mfa.satisfied', { session })`.
    Routes can opt into any registered policy by name (MFA, AAL2 step-up,
    recent-factor step-up, custom) without a codegen change. Pass
    `{ policy: false }` to validate the session only.
  - `@maroonedsoftware/policies` is now a direct dependency.

  #### Migration

  | Old                                      | New                                |
  | ---------------------------------------- | ---------------------------------- |
  | `requireSecurity({ requireMfa: true })`  | `requirePolicy()`                  |
  | `requireSecurity({ requireMfa: false })` | `requirePolicy({ policy: false })` |
  | `requireSecurity()` (default)            | `requirePolicy()`                  |

  Status code on MFA-denied requests changes from **401** to **403** (the
  policy framework's standard for "authenticated but not allowed"). The
  `WWW-Authenticate: Bearer error="mfa_required"` header is preserved on the
  new 403 so SPAs that gate re-auth on the header keep working.

  To grant MFA credit to OIDC sessions (or any single-factor session whose
  method delegates MFA upstream), register a custom policy at bootstrap:

  ```ts
  @Injectable()
  class OidcAwareMfaSatisfiedPolicy extends Policy<AuthMfaSatisfiedPolicyContext> {
    async evaluate({ session }) {
      if (session.factors.some(f => f.method === 'oidc')) return this.allow();
      if (session.factors.length >= 2 && !session.factors.every(f => f.kind === 'knowledge')) {
        return this.allow();
      }
      return this.deny('mfa_required').withHeaders({ 'WWW-Authenticate': 'Bearer error="mfa_required"' });
    }
  }

  registry.register(PolicyRegistryMap).useMap().add('auth.session.mfa.satisfied', OidcAwareMfaSatisfiedPolicy);
  ```

### Patch Changes

- Updated dependencies [b506f37]
  - @maroonedsoftware/policies@0.4.0

## 4.18.1

### Patch Changes

- Updated dependencies [ab8e734]
  - @maroonedsoftware/policies@0.3.0

## 4.18.0

### Minor Changes

- d84fc17: Rename the 10 bundled policy identifiers in `@maroonedsoftware/authentication` so every name lives under a single `auth.*` namespace, with sub-namespaces grouping related policies (`auth.factor.*` for input/profile gating, `auth.session.*` for session-state assertions, `auth.recovery.*`, `auth.support.*`). The class names exported from the package (`EmailAllowedPolicy`, `MfaRequiredPolicy`, …) are unchanged — only the string identifiers used to register against `PolicyService` change.

  Migration: update your `PolicyRegistryMap` wiring and any type maps you extend from `AuthenticationPolicyNames` / `AuthenticationPolicyContexts`:

  | Old                              | New                                    |
  | -------------------------------- | -------------------------------------- |
  | `'email.allowed'`                | `'auth.factor.email.allowed'`          |
  | `'phone.allowed'`                | `'auth.factor.phone.allowed'`          |
  | `'password.allowed'`             | `'auth.factor.password.allowed'`       |
  | `'oidc.profile.allowed'`         | `'auth.factor.oidc.profile.allowed'`   |
  | `'oauth2.profile.allowed'`       | `'auth.factor.oauth2.profile.allowed'` |
  | `'auth.mfa.required'`            | `'auth.session.mfa.required'`          |
  | `'auth.recent.factor'`           | `'auth.session.recent.factor'`         |
  | `'auth.assurance.level'`         | `'auth.session.assurance.level'`       |
  | `'recovery.allowed'`             | `'auth.recovery.allowed'`              |
  | `'support.verification.allowed'` | `'auth.support.verification.allowed'`  |

  Consumers that spread `AuthenticationPolicyMappings` into their registry pick up the new names automatically; consumers that registered policies by name explicitly (`map.set('email.allowed', EmailAllowedPolicy)`) must update each `set` call. The `AuthenticationPolicyNames` union is a string-literal type, so the TypeScript compiler will flag every stale reference.

## 4.17.0

### Minor Changes

- e840690: Adds an account recovery surface as a pure state machine parallel to
  `MfaOrchestrator`. Covers the four recovery scenarios — forgot password,
  MFA / lost second factor, account unlock, and full account recovery — and
  introduces recovery codes as a new factor.
  - **`RecoveryCodeFactorService`** — generates a batch of single-use,
    high-entropy backup codes per actor, hashed via the bundled
    `PasswordHashProvider` (Argon2id). Plaintext is returned exactly once at
    generation time; verification is rate-limited (`recovery:{actorId}`) and
    consumes a code single-use. New `RecoveryCodeFactorRepository` for storage.
  - **`RecoveryOrchestrator`** — state machine with `initiateRecovery`,
    `issueChannelChallenge`, `verifyChannel`, and `completeRecovery`. Reuses
    existing email/phone factor `issue*Challenge` paths for delivery and
    delegates password reset / unlock to `PasswordFactorService.changePassword`
    and `clearRateLimit`. Unknown identifiers return an empty-channels
    challenge to prevent user enumeration. The orchestrator returns structured
    data and lets consumers shape wire responses and invalidate auth sessions.
  - **`RecoverySessionService`** — short-lived, opaque, single-use session
    with **no JWT issuance path** and a distinct cache key prefix
    (`recovery_session_*`). Structurally cannot be resolved via
    `AuthenticationSessionService.getSession`, so a recovery token can never
    authorise application endpoints.
  - **`RecoveryAllowedPolicy`** (`'recovery.allowed'`) — registered in
    `AuthenticationPolicyMappings`. Default: allow when at least one eligible
    channel exists for the reason; full recovery requires either a recovery
    code or an admin-approval flag.
  - **`RecoveryChannelChallengeRequest`** and friends in `recovery/types.ts`
    for compile-time discriminated-union handling of the email / phone /
    recoveryCode channels.

  **Breaking-flavoured rename**: `MfaOrchestrator.startFactorChallenge` is
  renamed to `MfaOrchestrator.issueFactorChallenge` to match the per-factor
  `issueEmailChallenge` / `issuePhoneChallenge` family it delegates to (and the
  new `RecoveryOrchestrator.issueChannelChallenge`). Update call sites.

- b6e5df2: Adds a support-verification code surface — a rotating TOTP an authenticated
  user displays in their app and reads aloud to a customer-support agent so the
  agent can confirm they're speaking with the account holder.
  - **`SupportVerificationCodeService`** — issues and verifies a per-actor
    rotating 6-digit TOTP. Secrets are generated lazily on first
    `issueCode`, stored encrypted via `EncryptionProvider`, and rotate every
    30s. `verifyCode` accepts the current period ±1 (drift window) and records
    consumed counters in cache so the same code cannot be replayed within the
    verifier's drift window. Verification is rate-limited via the injected
    `RateLimiterCompatibleAbstract` keyed `support_verification:{actorId}`,
    and issuance/success/failure are emitted via the injected `Logger`. New
    `SupportVerificationSecretRepository` for storage.
  - **`SupportVerificationAllowedPolicy`** (`'support.verification.allowed'`) —
    registered in `AuthenticationPolicyMappings`. Default: allow when an
    authenticated actor is present, deny otherwise. Subclass to layer org-wide
    feature flags or tenant-level disablement.

  This is **not** an authentication factor: it grants no access on its own
  and never appears in `AuthenticationSessionFactor`. It is an out-of-band
  identity assertion for the support-call use case.

## 4.16.0

### Minor Changes

- 0825138: `DefaultMfaRequiredPolicy` now refines how it picks eligible second factors. A
  factor disqualifies if it's a knowledge factor (a second password adds no MFA
  value), if it's the exact same instance just used as primary (`methodId`
  matches), or if it's an `email`/`oidc` factor whose method matches the
  primary's (a different inbox or a different IdP isn't treated as a separate
  authenticator by default). Possession factors backed by physical devices —
  `fido`, `phone`, `authenticator` — qualify even when the primary used the
  same method, as long as the `methodId` differs (e.g. two FIDO keys, two
  phones).

  The previous policy unconditionally excluded `'oidc'` and `'email'` as
  second factors, which prevented common step-up flows like password →
  email-OTP. The previous policy also didn't exclude same-instance matches,
  which meant the primary factor could theoretically be reused as its own
  second factor if the caller passed it in `availableFactors`.

  Behavior change for consumers using the default policy:
  - **Newly requires MFA**: password-primary actor with an email or OIDC
    factor on file (previously bypassed MFA; now challenged for email-OTP or
    OIDC step-up).
  - **Newly requires MFA**: any actor with two of the same possession-method
    factor on file (two FIDO keys, two phones, two authenticator apps) — the
    second device now counts as a valid second factor.
  - **Newly skips MFA**: the (rare) case where `availableFactors` echoed back
    the exact same factor used as primary — the `methodId` match now excludes
    it. Previously the orchestrator relied on the caller to dedupe.

  Subclass `DefaultMfaRequiredPolicy` if you need to rule out specific methods
  unconditionally or restore the previous behavior.

- 2ec28e2: Refactor `MfaOrchestrator` to a pure state machine. `issueOrChallenge` and
  `completeMfa` now return data (`IssueOrChallengeResult`, `CompleteMfaResult`)
  instead of a wire-shaped `AuthenticationTokenResponse`; session minting and
  response shaping move to the consumer. Removes the
  `AuthenticationSessionService` dependency from the orchestrator and drops the
  `claims` / `sessionExpiration` parameters. The removed types
  `MfaRequiredResponse` and `AuthenticationTokenResponse` are no longer exported.

  This is an API change to `MfaOrchestrator`'s public surface, shipped as a
  minor bump because no published consumer has adopted the orchestrator yet.
  `MfaChallengeService`, `DefaultMfaRequiredPolicy`, and the per-factor services
  are unaffected — only direct callers of `MfaOrchestrator` need to migrate.

  Migration: replace `result.result === 'token'` with `result.kind === 'allow'`
  and mint the session yourself; replace `result.result === 'mfa_required'`
  with `result.kind === 'challenge'` and shape your own response from
  `result.challenge`.

- 92b1420: Adds two step-up policies that close the loop on the helpers already exported
  from this package (`matchesFactorConstraints`, `isFactorRecent`) and the
  `StepUpRequirement` shape from `@maroonedsoftware/policies`.
  - **`'auth.recent.factor'`** — `DefaultRecentFactorPolicy`. Generic step-up
    rule: allows when at least one factor in `context.factors` matches the
    supplied constraints (`anyOfKinds`, `anyOfMethods`, `excludeMethods`) and
    was re-verified within `context.within` of `envelope.now`. Denies with an
    embedded `StepUpRequirement` so clients can drive the right re-auth.
  - **`'auth.assurance.level'`** — `DefaultAssuranceLevelPolicy`. NIST 800-63B-
    style AAL1/AAL2 check. AAL1 allows when any one factor is fresh enough;
    AAL2 allows when the session has knowledge + possession/biometric, or two
    distinct non-knowledge factors (passwordless path, distinctness keyed on
    `(method, methodId)`). On deny, the `acceptableKinds` in the embedded
    step-up requirement points the client at the kinds that would actually
    raise the session to the target AAL.

  Both policies are agnostic to the consumer's actor model — callers pass
  `factors` through the policy `context` rather than the envelope. Gate on
  actor kind (e.g. reject non-human actors) at the call site or in a wrapping
  subclass.

  Both are registered in `AuthenticationPolicyMappings` and surfaced via
  `AuthenticationPolicyContexts` for compile-time `policyService.check` type
  safety, matching the convention used by `DefaultMfaRequiredPolicy`.

## 4.15.0

### Minor Changes

- 54dbb7c: Add optional `label` to `MfaEligibleFactor`

  `MfaEligibleFactor` now carries an optional `label?: string | null` field, surfaced through `DefaultMfaRequiredPolicy`, `MfaChallengePayload`, and `MfaRequiredResponse`. This lets factor-picker UIs (web, native) receive a human-readable name per eligible factor — e.g. "iPhone 15 Pro", "+1·····1234" — without having to re-join the eligible list to the actor's enrolled factors.

  Non-breaking and additive. Consumers that don't supply `label` on `AuthMfaRequiredPolicyFactor` get the existing behaviour (no `label` key on the output). Consumers that don't read `label` from the response are unaffected.

  To take advantage, populate `label` on the `availableFactors` you hand to `MfaOrchestrator.issueOrChallenge`; the policy preserves it and the orchestrator surfaces it on `MfaRequiredResponse.eligibleFactors`.

## 4.14.0

### Minor Changes

- f8a0156: Add MFA orchestration on top of the per-factor services.
  - New: `MfaChallengeService` issues, peeks, and redeems short-lived MFA challenges in cache. Default TTL is 5 minutes; redemption deletes the entry so a challenge id can be used at most once.
  - New: `MfaOrchestrator` runs the primary → challenge → secondary handoff. `issueOrChallenge` consults the `'auth.mfa.required'` policy; on allow it mints a session and returns `{ status: 'token' }`, on deny it stashes a challenge and returns `{ status: 'mfa_required' }`. `startFactorChallenge` dispatches to the matching factor service and surfaces the recipient and one-time `code` on its `phone` and `email` responses — the caller is responsible for delivery (SMS provider, transactional email, …), matching the convention used directly by the per-factor services. `completeMfa` peeks the challenge, validates the proof via the matching factor service, redeems the challenge on success, and mints a session that records both factors.
  - New: `DefaultMfaRequiredPolicy` (registered under `'auth.mfa.required'` via `AuthenticationPolicyMappings`) — requires MFA when at least one of the actor's `availableFactors` is not a knowledge factor and not `'oidc'` or `'email'`. Subclass to layer org-level overrides or risk scoring.
  - New types: `TargetActor<K>`, `MfaEligibleFactor`, `MfaChallengePayload`, `MfaRequiredResponse`, `AuthenticationTokenResponse`, `FactorChallengeStartRequest`/`Response`, `FactorChallengeProof`.

## 4.13.0

### Minor Changes

- 47c201a: Replace `Pbkdf2PasswordHashProvider` with `Argon2idPasswordHashProvider` as the bundled `PasswordHashProvider` implementation.
  - New: `Argon2idPasswordHashProvider` and `ARGON2ID_DEFAULTS`. Produces a self-describing PHC string (`$argon2id$v=19$m=…,t=…,p=…$<salt>$<hash>`) in the `hash` column and leaves `salt` empty. OWASP Password Storage Cheat Sheet (2024) profile: `m=19456 KiB, t=2, p=1, outputLen=32`.
  - Removed: `Pbkdf2PasswordHashProvider`. There is no in-package migration path — consumers with existing PBKDF2-hashed passwords must continue to ship their own PBKDF2 provider (subclass `PasswordHashProvider`) or run a coordinated reset.
  - DI binding: bind `Argon2idPasswordHashProvider` as the `PasswordHashProvider`.
  - New runtime dependency: `@node-rs/argon2` (NAPI-RS prebuilt binaries, no `node-gyp`). If your install uses pnpm's `onlyBuiltDependencies` allowlist, add `@node-rs/argon2` to it.
  - Schema unchanged. Argon2id rows store the PHC string in `hash` and `''` in `salt`; ad-hoc SQL that assumes `salt != ''` for password rows will need updating.

- 4f12151: Replace `callbackUrl: URL` with `params: AuthorizationCallbackParams` on `OAuth2FactorService.completeAuthorization` and `OidcFactorService.completeAuthorization`. Callers parse the standardized OAuth 2.0 / OIDC authorization-response payload (RFC 6749 §4.1.2, RFC 9207 `iss`) once at the HTTP boundary — typically `Object.fromEntries(ctx.query)` — and pass it through. The shape mirrors `URLSearchParams` entries: standard fields (`code`, `state`, `error`, `error_description`, `error_uri`, `iss`) are typed, and the index signature preserves provider-specific extras (Google `hd` / `authuser`, Microsoft `session_state`, etc.) without re-shaping.

  Both services now also:
  - Handle the `error` response (RFC 6749 §4.1.2.1) explicitly — throws `httpError(400)` with the IdP's `error` / `error_description` / `error_uri` in the response details instead of falling through as "missing state".
  - (OIDC only) Verify `iss` against the discovered issuer (RFC 9207) when the caller supplies it. Mismatch throws `httpError(400)`.

  Add a `'oauth2.profile.allowed'` / `'oidc.profile.allowed'` policy hook for provider-specific gating (Workspace `hd` enforcement, sub allowlists, claim-driven rules). Each factor service injects `PolicyService` and calls `check` after the verified profile is built; consumers register a subclass of the bundled `OAuth2ProfileAllowedPolicy` / `OidcProfileAllowedPolicy` (both default to allow-all) to add their own rules. Mirrors the existing `'email.allowed'` pattern. The default policies must be registered at DI bootstrap — `AuthenticationPolicyMappings` now includes both names so spreading it into your `PolicyRegistryMap` covers the new hooks.

  Breaking changes:
  - `OAuth2FactorService.completeAuthorization({ callbackUrl })` → `completeAuthorization({ params })`.
  - `OidcFactorService.completeAuthorization({ callbackUrl })` → `completeAuthorization({ params })`.
  - `OAuth2FactorService` and `OidcFactorService` constructors gain a trailing `PolicyService` parameter; `'oauth2.profile.allowed'` and `'oidc.profile.allowed'` must be registered (the bundled default policies allow-all).

## 4.12.0

### Minor Changes

- 33fa7b0: Unify factor repositories under a shared `FactorRepository<TFactor, CreateValue, LookupValue>` base contract. Every factor repository (email, password, phone, authenticator, fido, oidc, oauth2) now extends the same base interface from `@maroonedsoftware/authentication`'s new `Factor` / `FactorRepository` types, gaining a uniform `createFactor` / `listFactors` / `lookupFactor` / `findFactor?` / `getFactor` / `deleteFactor` surface.

  The base contract distinguishes per-actor scoped lookups from global ones:
  - `lookupFactor(actorId, value)` — required. Scoped: "does this actor have this value?".
  - `findFactor?(value)` — optional. Global: "who has this value?". Email, OAuth2, and OIDC narrow it to required because their lookup values (email address, `(provider, subject)`) are unique system-wide.

  Breaking changes for repository implementers:
  - `PasswordFactorRepository`: `createFactor(actorId, value, needsReset)` → `createFactor(actorId, value)` (with `needsReset` moved onto `PasswordValue`); same for `updateFactor`. `getFactor(actorId)` and `deleteFactor(actorId)` now take `(actorId, factorId)` — pass `actorId` for both since password factors are one-per-actor. New required `listFactors`.
  - `PhoneFactorRepository`: `findFactor(actorId, value)` renamed to `lookupFactor(actorId, value)`. New required `listFactors`.
  - `EmailFactorRepository`: global `lookupFactor(value)` renamed to `findFactor(value)`. New required per-actor `lookupFactor(actorId, value)` and `listFactors`.
  - `AuthenticatorFactorRepository` / `FidoFactorRepository`: new required `listFactors` (and `lookupFactor` for authenticator).
  - `OidcFactorRepository` / `OAuth2FactorRepository`: `createFactor(args: { actorId, ... })` → `createFactor(actorId, value)`. `lookupFactor(provider, subject)` renamed to `findFactor({ provider, subject })`. `listFactorsForActor(actorId)` renamed to `listFactors(actorId, active?)`. `OidcFactor` / `OAuth2Factor` now extend the shared `Factor` type rather than redeclaring `id` / `actorId` / `active`.

  Service-layer consequences:
  - `EmailFactorService.lookupFactor(value)` renamed to `findFactor(value)`.
  - `OidcFactorService.lookupFactor(provider, subject)` and `OAuth2FactorService.lookupFactor(provider, subject)` renamed to `findFactor(provider, subject)`.
  - Each factor service now exposes uniform `getFactor`, `listFactors`, `lookupFactor`, and `deleteFactor` passthroughs for account-management UIs.
  - `EmailFactorService` adds `createFactor(actorId, value)` for trusted callers (invite flows, admin tools) that need to skip OTP/magic-link verification but keep policy and invite-only-domain checks.

  Also fixes a `clearRateLimit` typo in `PasswordFactorService` that double-awaited the rate-limiter delete.

## 4.11.0

### Minor Changes

- 630b492: Add `'oidc'` to `AuthenticationFactorMethod` so OIDC factors can be recorded on a session alongside the other built-in methods.

## 4.10.0

### Minor Changes

- 058fe78: `createFidoAuthorizationChallenge` now also returns `assertion.rawChallenge` — the same value as `assertion.challenge` but as a raw `Buffer` instead of a base64 string — for callers that want to forward the bytes to the WebAuthn client without decoding.

## 4.9.0

### Minor Changes

- e3f1419: `FidoFactorService` registration and challenge results now nest the WebAuthn payload under a single `attestation`/`assertion` key so callers can forward it directly to `navigator.credentials.create`/`get` without spreading.
  - `registerFidoFactor` now returns `{ registrationId, attestation: { rp, user, challenge, pubKeyCredParams, timeout, attestation }, expiresAt, issuedAt, alreadyRegistered }`. The previous `attestationOptions` / top-level `user` / `challenge` / `attestation` (conveyance) fields are gone.
  - `createFidoAuthorizationChallenge` now returns `{ challengeId, assertion: { ...assertionOptions, challenge, allowCredentials }, expiresAt, issuedAt, alreadyIssued }`. The previous `assertionOptions` / top-level `challenge` / `allowCredentials` fields are gone.

  Migration: replace `result.attestationOptions` / `result.user` / `result.challenge` / `result.attestation` with `result.attestation.<field>`, and `result.assertionOptions` / `result.challenge` / `result.allowCredentials` with `result.assertion.<field>`.

## 4.8.0

### Minor Changes

- 2502e3d: Authenticator and FIDO factors gain an optional `label` field so callers can attach a human-readable name (e.g. "Personal phone", "MacBook Touch ID") to each factor.
  - `AuthenticatorFactorService.registerAuthenticatorFactor` signature is now `(actorId, label?, options?, registrationId?)` — `label` is inserted as the second argument. Migration: existing calls of the form `registerAuthenticatorFactor(actorId, options)` must become `registerAuthenticatorFactor(actorId, undefined, options)`.
  - `FidoFactorService.registerFidoFactor`'s `options.label` is forwarded to the new factor.
  - `FidoFactorRepository.createFactor(actorId, options)` now takes a single `FidoFactorOptions` object instead of positional `(publicKey, publicKeyId, counter, active)` arguments. The `active` parameter is removed; implementations should default new factors to active. A new exported `FidoFactorOptions` type captures the persisted shape.
  - `AuthenticatorFactor` and `FidoFactor` both gain an optional `label?: string` field.

  The previously-stale `FidoAttestation` export has been removed.

- 915681d: `FidoFactorService` now mirrors the registration/sign-in shape of the email and phone services, with idempotent flows keyed by ids:
  - `registerFidoFactor` returns `{ registrationId, attestationOptions, user, challenge, attestation, expiresAt, issuedAt, alreadyRegistered }` instead of a `FidoAttestation`, and accepts an optional caller-supplied `registrationId`. Calling it again for the same actor (or the same `registrationId`) returns the cached payload with `alreadyRegistered: true`.
  - `createFidoFactorFromRegistration(actorId, registrationId, credential)` now requires `registrationId` and throws HTTP 404 (was HTTP 401 `invalid_registration`) when the registration is missing or expired.
  - `createFidoAuthorizationChallenge(actorId, factorId, options?)` takes a new `factorId` parameter. When provided, the challenge is scoped to that single factor and the verifier enforces that the credential belongs to it. When omitted, all of the actor's active factors are eligible. The return shape is now `{ challengeId, assertionOptions, challenge, allowCredentials, expiresAt, issuedAt, alreadyIssued }`, and back-to-back calls for the same `(actorId, factorId)` return the cached challenge.
  - `verifyFidoAuthorizationChallenge(challengeId, credential)` is keyed by `challengeId` (was `actorId`). It now throws HTTP 404 when the challenge is missing/expired, and HTTP 401 with `error="invalid_factor"` when the credential does not belong to the scoped factor.
  - New `hasPendingRegistration(registrationId)` and `hasPendingChallenge(challengeId)` helpers.
  - `FidoFactorRepository` adds a new `lookupFactor(actorId, credentialId)` method (the credential-id lookup that `getFactor` previously did); `getFactor(actorId, factorId)` is now keyed by the factor row id.

  Migration: thread the new `registrationId` and `challengeId` values through your client/server roundtrip, pass `factorId` (or `undefined`) to `createFidoAuthorizationChallenge`, and add `lookupFactor` to your `FidoFactorRepository` implementation.

## 4.7.0

### Minor Changes

- 42a3ee3: `FidoFactorServiceOptions` gains optional `rpId`, `rpName`, `rpOrigin`, and `rpIcon` defaults (defaulting to `localhost`/`Localhost`/`http://localhost`). The corresponding fields on `RegisterFidoFactorOptions` and `AuthorizeFidoFactorOptions` are now optional and fall back to those defaults, and `createFidoAuthorizationChallenge` may be called without an `options` argument. Existing callers that pass `rpId`/`rpName`/`rpOrigin` per call continue to work unchanged.

## 4.6.0

### Minor Changes

- af5cb70: `PhoneFactorService` now generates and verifies OTP codes for phone factor registration and adds a sign-in challenge flow that mirrors `EmailFactorService`. `registerPhoneFactor` now returns a `code` (the OTP to SMS to the user) and no longer returns `value`; `createPhoneFactorFromRegistration` now requires a third `code` argument and throws HTTP 400 when the code is invalid. New methods `issuePhoneChallenge`, `verifyPhoneChallenge`, and `hasPendingChallenge` provide a sign-in flow for existing active phone factors. The constructor now requires an `OtpProvider` dependency, and both `PhoneFactorServiceOptions` and `EmailFactorServiceOptions` gain an optional `tokenLength` (default `6`) that controls the length of generated OTP codes.

  Migration: pass an `OtpProvider` to `PhoneFactorService`, drop the `value` from `registerPhoneFactor`'s destructure (the phone number is whatever you passed in), and forward the user-submitted code as the third argument to `createPhoneFactorFromRegistration`.

## 4.5.1

### Patch Changes

- Updated dependencies [4814eff]
  - @maroonedsoftware/cache@0.1.4

## 4.5.0

### Minor Changes

- 87792a2: Rename the bundled policy names from `'email_allowed'` / `'phone_allowed'` to `'email.allowed'` / `'phone.allowed'` to use a dotted naming convention that reads better as a namespace and matches the convention `AuthenticationPolicyMappings` will use going forward. `EmailFactorService` and `PhoneFactorService` now call `policyService.check('email.allowed', ...)` and `policyService.check('phone.allowed', ...)` respectively.

  Migration: in your `PolicyRegistryMap` setup, change `map.set('email_allowed', EmailAllowedPolicy)` to `map.set('email.allowed', EmailAllowedPolicy)` and `map.set('phone_allowed', PhoneAllowedPolicy)` to `map.set('phone.allowed', PhoneAllowedPolicy)`. If you depend on `AuthenticationPolicyNames` / `AuthenticationPolicyContexts` directly, the keys in those types change accordingly.

## 4.4.1

### Patch Changes

- Updated dependencies [ae918b6]
  - @maroonedsoftware/policies@0.2.0

## 4.4.0

### Minor Changes

- 82bac7f: Rename `PolicyMappings`, `PolicyNames`, and `PolicyContexts` to `AuthenticationPolicyMappings`, `AuthenticationPolicyNames`, and `AuthenticationPolicyContexts` so they don't collide when an application bundles policy mappings from multiple `@maroonedsoftware/*` packages.

  Migration: rename references at every import site. The runtime values and context shapes are unchanged.

## 4.3.0

### Minor Changes

- b82c093: Extract email/phone allow rules into the new `@maroonedsoftware/policies` package.

  The new package introduces a small DI-friendly policy framework: a `Policy` base class with `allow()` / `deny(reason, details?)` / `denyStepUp(reason, requirement)` helpers, a discriminated `PolicyResult`, and a typed `PolicyService` (`check` / `assert`) that resolves named policies through a `PolicyRegistryMap`. Subclass `BasePolicyService` to supply a per-evaluation `PolicyEnvelope` (at minimum `now: DateTime`).

  Breaking changes in `@maroonedsoftware/authentication`:
  - `AllowlistProvider` and `AllowlistProviderOptions` are removed. Email/phone validation is now dispatched through `PolicyService` from `@maroonedsoftware/policies`.
  - `EmailFactorService` and `PhoneFactorService` constructors now take `PolicyService` (replacing `AllowlistProvider`).
  - New `EmailAllowedPolicy` (with `EmailAllowedPolicyOptions.emailDomainDenyList`) and `PhoneAllowedPolicy` ship in this package; register them under the policy names `'email_allowed'` and `'phone_allowed'` respectively. Bundled factor services call `policyService.check('email_allowed', { value })` and `policyService.check('phone_allowed', { value })`, then map the `reason` on a denial to HTTP 400 (same external behaviour as before for default consumers).

  Migration: replace the `AllowlistProvider` registration with bindings for `EmailAllowedPolicy` and `PhoneAllowedPolicy` plus a `PolicyService` (typically a `BasePolicyService` subclass) and a `PolicyRegistryMap` that maps `'email_allowed'` and `'phone_allowed'` to those policies. Move any `emailDomainDenyList` configuration from `AllowlistProviderOptions` to `EmailAllowedPolicyOptions`. Custom subclasses that returned non-default `reason` strings continue to work — the factor services pass unknown reasons through unchanged.

  Also exports `matchesFactorConstraints` and `isFactorRecent` helpers (groundwork for step-up policies).

### Patch Changes

- Updated dependencies [b82c093]
  - @maroonedsoftware/policies@0.1.0

## 4.2.0

### Minor Changes

- b2fbd4f: Add `OtpProviderMock`, a drop-in replacement for `OtpProvider` for local development and integration tests. `generate` always returns `'000000'`, `validate` always returns `true`, and every call logs a warning to the injected `Logger`. Never register in production.
- 1cea32d: Reshape `AllowlistProvider` to return a result instead of throwing. Methods are renamed `ensureEmailIsAllowed` → `checkEmailIsAllowed` and `ensurePhoneIsAllowed` → `checkPhoneIsAllowed`, and now return `Promise<AllowListResult>` (`{ allowed: true } | { allowed: false, reason?: 'invalid_format' | 'deny_list' | string }`). The bundled `EmailFactorService` and `PhoneFactorService` translate a failed check into HTTP 400 with `{ value: reason }`, so the externally observable behaviour for default consumers is unchanged. Subclasses can now report rejections without committing to an HTTP-shaped error. The `AllowListResult` type is exported.

## 4.1.0

### Minor Changes

- 164a27e: Extract email and phone factor allow/deny rules into a new injectable `AllowlistProvider`. `EmailFactorServiceOptions` no longer accepts a `denyList`; configure `AllowlistProviderOptions` with `emailDomainDenyList` instead. `EmailFactorService` and `PhoneFactorService` constructors now take a required `AllowlistProvider`. Subclass `AllowlistProvider` to plug in stricter validation (regional phone filtering, dynamic deny lists, MX checks, etc.) without touching the factor services.

## 4.0.0

### Major Changes

- 24450df: Rename `AuthenticationContext` to `AuthenticationSession`, drop the legacy `actorId` / `actorType` / `roles` shape, and consolidate the type export point.

  Breaking changes:
  - `AuthenticationContext` → `AuthenticationSession`. The interface fields are now `subject` (replaces `actorId` / `actorType`), `sessionToken`, `issuedAt`, `lastAccessedAt`, `expiresAt`, `factors`, and `claims`.
  - `invalidAuthenticationContext` → `invalidAuthenticationSession`.
  - `AuthenticationFactor` → `AuthenticationSessionFactor`. Each factor now carries `methodId`, `issuedAt`, and `authenticatedAt`; the old `lastAuthenticated` field is renamed to `authenticatedAt`. `method` is now typed as `AuthenticationFactorMethod` (`'phone' | 'password' | 'authenticator' | 'email' | 'fido'`).
  - `roles` has been removed from the session shape. `requireSecurity` no longer enforces role membership and only checks that an authenticated session is present; the `roles` option on `SecurityOptions` is reserved for future use but currently inert.
  - `ctx.authenticationContext` on `ServerKitContext` (from `@maroonedsoftware/koa`) → `ctx.authenticationSession`.
  - The `authentication.context.ts` module has been removed; its exports now live in `types.ts`. Existing top-level imports from `@maroonedsoftware/authentication` continue to work under the new names.

  Migration: rename `AuthenticationContext` → `AuthenticationSession`, `invalidAuthenticationContext` → `invalidAuthenticationSession`, `ctx.authenticationContext` → `ctx.authenticationSession`. Replace `actorId` / `actorType` with `subject` and remove any reads of `roles` from sessions; if you depended on `requireSecurity({ roles })` for authorization, gate routes on session claims instead until the role check is reintroduced.

## 3.0.0

### Major Changes

- 2620573: Factor service verify/create/update/change methods now return the full factor object instead of just an id or `{ actorId, factorId }` pair. `EmailFactorService.verifyEmailChallenge` and `FidoFactorService.verifyFidoAuthorizationChallenge` also re-check that the matching factor is still active and throw HTTP 401 with `WWW-Authenticate: Bearer error="invalid_factor"` when it has been deleted or deactivated since the challenge was issued.

  Affected methods:
  - `AuthenticatorFactorService.validateFactor` now returns `AuthenticatorFactor` (was `void`).
  - `EmailFactorService.verifyEmailChallenge` now returns `EmailFactor` (was `{ actorId, factorId }`).
  - `FidoFactorService.createFidoFactorFromRegistration` now returns `FidoFactor` (was `string`).
  - `FidoFactorService.verifyFidoAuthorizationChallenge` now returns `FidoFactor` (was `{ actorId, factorId }`); the unknown-credential branch now throws `error="invalid_factor"` instead of `error="invalid_credentials"`.
  - `PasswordFactorService.createPasswordFactor`, `updatePasswordFactor`, `verifyPassword`, and `changePassword` now return `PasswordFactor` (was `string`).

## 2.3.0

### Minor Changes

- 5bb6817: Export `AuthenticationFactorMethod`, the union of built-in factor method names (`'phone' | 'password' | 'authenticator' | 'email' | 'fido'`) previously inlined on `AuthenticationSessionFactor.method`.

## 2.2.1

### Patch Changes

- 9e2c2de: chore: update package versions for dependencies and devDependencies
- Updated dependencies [9e2c2de]
  - @maroonedsoftware/cache@0.1.3
  - @maroonedsoftware/encryption@0.4.0
  - @maroonedsoftware/errors@1.6.0
  - @maroonedsoftware/logger@1.1.0
  - @maroonedsoftware/utilities@1.7.0

## 2.2.0

### Minor Changes

- e57e48a: `AuthenticationSessionService.issueTokenForSession` now embeds session claims under a single nested `claims` object inside the JWT payload instead of spreading them onto the top-level payload. This avoids accidental collisions with reserved JWT fields, but consumers that decode the token directly and read claim keys off `jwtPayload.<claim>` must move to `jwtPayload.claims.<claim>`. Internal usage via `lookupSessionFromJwt` and `AuthenticationContext.claims` is unaffected (claims are read from the session, not the token).

## 2.1.0

### Minor Changes

- ea5521d: Add `PasswordFactorService.clearRateLimit(actorId)` to reset the verify-password rate-limiter counter for an actor — useful after an out-of-band recovery (magic-link sign-in, admin unlock) so the next password attempt isn't blocked by accumulated 429s.

## 2.0.0

### Major Changes

- 0ca3ef5: Rename `PasswordFactorService.checkStrength` to `checkPasswordStrength` for parallelism with `ensurePasswordStrength`. Callers on 1.1.0 must rename their call sites.

## 1.1.0

### Minor Changes

- 8802197: Add `hasPendingRegistration`, `checkStrength`, and `ensurePasswordStrength` to `PasswordFactorService`. `hasPendingRegistration` mirrors the email/phone/authenticator factor services for staged-registration UI flows. `checkStrength` and `ensurePasswordStrength` are pass-throughs to the injected `PasswordStrengthProvider` so callers can surface live strength feedback (e.g. a sign-up form meter) without taking a separate dependency on the provider.

## 1.0.0

### Major Changes

- 0a3a7d5: Align registration flows across factor services and decouple registration from actor binding.
  - `PhoneFactorService.registerPhoneFactor` no longer takes `actorId` (only `value` and an optional caller-supplied `registrationId`). Phone registrations are now keyed by phone number alone; the actor is bound at completion time. The "already registered as a factor" 409 check has been removed — callers that need uniqueness should enforce it before completing the registration.
  - `AuthenticatorFactorService.registerAuthenticatorFactor` is now idempotent: repeat calls for the same actor (or supplied `registrationId`) return the cached secret/uri/qrCode and `alreadyRegistered: true`. The return type now includes `issuedAt` and `alreadyRegistered`.
  - `AuthenticatorFactorService.createAuthenticatorFactorFromRegistration`, `PhoneFactorService.createPhoneFactorFromRegistration` now return the persisted factor instead of just the factor id, and clear their cached registration entries on success. `PhoneFactor`'s registration-mismatch 400 has been removed (the registration no longer tracks the actor).
  - `EmailFactorService.registerEmailFactor` and `PasswordFactorService.registerPasswordFactor` accept an optional caller-supplied `registrationId` for deterministic idempotent retries.

### Minor Changes

- bf8f78e: Add a staged registration flow to `PasswordFactorService`. New methods `registerPasswordFactor(password)` and `createPasswordFactorFromRegistration(actorId, registrationId)` let callers stage a strength-checked, hashed password in the cache before the actor record exists, then bind it to the actor in a second step. Mirrors the existing email factor registration shape. The constructor now requires a `CacheProvider` (resolved automatically by the DI container).

## 0.23.0

### Minor Changes

- afaa0af: Add OpenID Connect and OAuth 2.0 authentication factors.

  The new `OidcFactorService` (backed by `openid-client`) and `OAuth2FactorService` (adapter-based, recommended pairing with `arctic`) cover SSO sign-in, account linking, and refresh-token rotation:
  - Single-step `beginAuthorization` / `completeAuthorization` flow that mirrors the email-factor pattern.
  - Per-provider config via `OidcProviderRegistry` / `OAuth2ProviderRegistry` (Google, LinkedIn, Microsoft for OIDC; GitHub, Discord, Twitter/X for OAuth 2.0).
  - Public-client support — omit `clientSecret` and the OIDC service falls back to `None()` client auth with mandatory PKCE.
  - Optional refresh-token persistence (envelope-encrypted via `@maroonedsoftware/encryption`), opt-in per provider with `persistRefreshToken: true`.
  - Auto-link by verified email via the `OidcActorEmailLookup` / `OAuth2ActorEmailLookup` interfaces apps implement to bridge to their existing account store. Unverified email matches surface as `kind: 'new-user'` with an `emailConflict` discriminant so UIs can require sign-in to the existing account before linking.

## 0.22.0

### Minor Changes

- f7eaa33: Add `EmailFactorService.getRedirectHtml(redirectUrl)` for the magic link flow. Returns a minimal HTML page that defers navigation to `window.onload` (sidestepping mail-client URL pre-fetchers that would otherwise burn the one-time token) along with a freshly generated CSP nonce to echo in a `script-src 'nonce-…'` header. URLs that aren't `http:` or `https:` are rejected with HTTP 400.
- f7eaa33: feat: add getRedirectHtml helper for email magic link flow
  - Returns an HTML landing page that defers redirection to window.onload to defeat mail-client URL pre-fetchers, paired with a CSP nonce the caller echoes in a script-src header. Non-http(s) schemes are rejected with 400.

## 0.21.0

### Minor Changes

- 28b3a92: feat: add pending registration and challenge checks for authentication factors
  - Introduced `hasPendingRegistration` method in Authenticator, Email, and Phone factor services to verify if a registration is cached and unexpired.
  - Added `hasPendingChallenge` method in Email factor service to check for cached challenges.
  - Updated documentation to reflect new methods and their usage.
  - Enhanced unit tests to cover the new functionality for pending registrations and challenges across all factor services.

## 0.20.0

### Minor Changes

- 951a245: refactor: update email verification to email challenge
  - Renamed methods and types related to email verification to reflect a challenge-based approach, enhancing clarity in the authentication flow.
  - Updated documentation and comments to align with the new terminology, including changes from `createEmailVerification` to `issueEmailChallenge` and `verifyEmailVerification` to `verifyEmailChallenge`.
  - Adjusted caching mechanisms and payload structures to support the new challenge system.
  - Enhanced unit tests to validate the updated challenge functionality and ensure proper behavior in various scenarios.

## 0.19.0

### Minor Changes

- fab17af: refactor: enhance email and phone factor services with idempotency and cache management
  - Updated `createEmailVerification` and `registerPhoneFactor` methods to support idempotency, returning existing verifications and registrations when applicable.
  - Improved cache management by deleting cached entries after successful registrations and verifications to prevent replay attacks.
  - Adjusted return types in method documentation to reflect new properties, including `alreadyIssued` for email verifications and `value` for phone registrations.
  - Enhanced unit tests to cover new functionality and ensure proper cache behavior.

## 0.18.0

### Minor Changes

- c81ebcb: refactor: rename doesEmailExist to lookupFactor in EmailFactorRepository
  - Updated the method name from `doesEmailExist` to `lookupFactor` for clarity in the EmailFactorRepository interface.
  - Adjusted the corresponding service and test files to reflect the new method name and updated return type documentation.
  - Enhanced README documentation to describe the new method functionality.

## 0.17.0

### Minor Changes

- 82ce3aa: refactor: update authentication session handling to use Luxon DateTime and rename session token handling in authentication package
  - Changed session and factor timestamps from Unix integers to Luxon DateTime instances for improved date handling.
  - Updated serialization and deserialization methods to convert DateTime to Unix integers at the cache boundary.
  - Enhanced README documentation to reflect changes in session structure and data types.
  - Adjusted unit tests to accommodate new DateTime handling in session management.
  - Updated the naming of session token properties from `token` to `sessionToken` for clarity and consistency across the authentication module.
  - Adjusted methods and documentation to reflect the new naming convention, including `issueTokenForSession` and related session management functions.
  - Modified unit tests to ensure compatibility with the updated session token structure.

## 0.16.0

### Minor Changes

- e111278: feat: implement PKCE support in authentication package
  - Introduced `PkceProvider` for cache-backed storage of PKCE state, enabling OAuth 2.0 PKCE flows.
  - Updated `EmailFactorService` and `PhoneFactorService` to return `alreadyRegistered` flag for pending registrations, improving user experience by preventing duplicate notifications.
  - Enhanced README documentation with PKCE usage examples and details.
  - Added unit tests for `PkceProvider` and updated existing tests for email and phone factor services to cover new functionality.

### Patch Changes

- Updated dependencies [e111278]
  - @maroonedsoftware/encryption@0.4.0

## 0.15.0

### Minor Changes

- 1d79133: feat: integrate FIDO2/WebAuthn support into authentication package
  - Added FIDO2/WebAuthn factors to the authentication utilities, enabling passkey and security-key registration and sign-in via `FidoFactorService`.
  - Updated README to include FIDO2/WebAuthn usage details and examples.
  - Enhanced email factor service to check for invite-only domains during registration.
  - Refactored password strength validation to utilize a dedicated `PasswordStrengthProvider`.
  - Introduced unit tests for new FIDO factor service and updated email factor service tests to cover new domain checks.

### Patch Changes

- Updated dependencies [7624166]
- Updated dependencies [e9a18b6]
  - @maroonedsoftware/errors@1.6.0
  - @maroonedsoftware/encryption@0.3.0
  - @maroonedsoftware/cache@0.1.2

## 0.14.1

### Patch Changes

- Updated dependencies [4996c32]
  - @maroonedsoftware/encryption@0.2.0

## 0.14.0

### Minor Changes

- 5151eac: refactor: convert expiresAt to DateTime in Email and Phone factor services
  - Updated the EmailFactorService and PhoneFactorService to return expiresAt as a DateTime object instead of a raw timestamp.
  - Adjusted unit tests for both services to validate the type of expiresAt and ensure it matches the expected value.

## 0.13.0

### Minor Changes

- b07bec3: fix: correct email existence check in EmailFactorService
  - Updated the condition in the registerEmailFactor method to throw a 409 error when an email already exists.
  - Adjusted the corresponding unit test to reflect the change in logic, ensuring it now tests for the correct scenario where an email is already registered.

## 0.12.0

### Minor Changes

- f988d31: feat: implement injectable abstract classes for authentication factors
  - Added @Injectable() decorator to AuthenticatorFactorRepository, EmailFactorRepository, PasswordFactorRepository, and PhoneFactorRepository, enabling dependency injection.
  - Updated the structure of the repository classes to support better integration with the dependency injection framework.

## 0.11.0

### Minor Changes

- bc92b8e: feat: add actorId to authentication factors
  - Added actorId property to AuthenticatorFactor, EmailFactor, PasswordFactor, and PhoneFactor interfaces to associate factors with their respective actors.
  - Updated createFactor method in EmailFactorRepository to remove the verificationMethod parameter.
  - Adjusted related tests to reflect these changes, ensuring consistency across the authentication factors.

- ef3b5b1: feat: normalize email input in registerEmailFactor

## 0.10.0

### Minor Changes

- d1270bb: feat: introduce TypeScript configuration and refactor repository interfaces
  - Added a new TypeScript configuration file for tests in the authentication package.
  - Refactored repository classes for authenticator, email, password, and phone factors to use interfaces instead of abstract classes, improving clarity and flexibility.
  - Updated import statements to use type imports where applicable, enhancing type safety and reducing unnecessary runtime overhead.
  - Added unit tests for the password factor service to ensure functionality and robustness.

## 0.9.1

### Patch Changes

- Updated dependencies [4e9ccf4]
  - @maroonedsoftware/utilities@1.7.0
  - @maroonedsoftware/errors@1.5.0
  - @maroonedsoftware/cache@0.1.1
  - @maroonedsoftware/encryption@0.1.1

## 0.9.0

### Minor Changes

- 60870fc: chore - release

## 0.8.0

### Minor Changes

- 687c984: Implement cache provider for authentication services
  - Introduced a new `@maroonedsoftware/cache` package with a `CacheProvider` interface and an `IoRedisCacheProvider` implementation using ioredis.
  - Updated authentication services to utilize the new cache provider, replacing direct cache provider imports with the new package.
  - Removed the old cache provider implementation from the authentication package.
  - Added tests for the new cache provider to ensure functionality and reliability.
  - Updated README and documentation for the cache package to guide usage and implementation.

### Patch Changes

- Updated dependencies [687c984]
  - @maroonedsoftware/utilities@1.6.0
  - @maroonedsoftware/cache@0.1.0

## 0.7.0

### Minor Changes

- f9aa6d6: Updated cache retrieval methods in AuthenticationSessionService, AuthenticatorFactorService, EmailFactorService, and PhoneFactorService to remove generic type parameters for improved clarity.

## 0.6.0

### Minor Changes

- 7b70566: - Updated EmailFactorServiceOptions, PhoneFactorServiceOptions, and AuthenticatorFactorServiceOptions to use class-based structure for better type safety and immutability.

## 0.5.0

### Minor Changes

- 79fde38: Introduce server-side session management and a suite of MFA features. Adds AuthenticationSessionService and related types (AuthenticationSession, AuthenticationSessionFactor, AuthenticationToken), authenticator/email/phone factor repositories and services, OTP/JWT/cache/password-strength providers, and encryption dependency.

### Patch Changes

- Updated dependencies [5c4756a]
- Updated dependencies [bcbdcb8]
  - @maroonedsoftware/utilities@1.5.0
  - @maroonedsoftware/encryption@0.1.0

## 0.4.0

### Minor Changes

- 66949c3: Replace the session-centric authenticationId with actorId and actorType in the authentication context and invalidAuthenticationContext. Export basic authentication handler and issuer from the package index.

## 0.3.0

### Minor Changes

- 6fe8bc4: Introduce HTTP Basic auth support: add BasicAuthenticationHandler that base64-decodes the credential, validates the scheme (must be exactly "basic"), splits username:password, and delegates verification to a DI-resolved BasicAuthenticationIssuer. Add an abstract BasicAuthenticationIssuer with an async verify(username, password) contract returning an AuthenticationContext.

## 0.2.0

### Minor Changes

- 922f585: upgrading to typescript 6

### Patch Changes

- Updated dependencies [922f585]
  - @maroonedsoftware/logger@1.1.0

## 0.1.0

### Minor Changes

- e5dc109: added jwt authentication handler
