# @maroonedsoftware/authentication

Authentication utilities for ServerKit. Provides scheme-based handler dispatch, session management, JWT issuance, OTP generation, password strength checking, password factor flows, email factor flows, authenticator app (TOTP/HOTP) factor flows, phone number factor flows, FIDO2/WebAuthn factor flows, OpenID Connect SSO (Google, Microsoft, LinkedIn, Apple, …), and OAuth 2.0 SSO (GitHub, Discord, Twitter/X, …) — all with full dependency injection support via [injectkit](https://www.npmjs.com/package/injectkit).

## Installation

```bash
pnpm add @maroonedsoftware/authentication
```

## Features

- **Scheme-based dispatch** — register a handler per `Authorization` scheme (`Bearer`, `Basic`, or any custom scheme) and the right one is called automatically
- **`AuthenticationSession`** — a typed session object carrying subject, session token, satisfied MFA factors, and arbitrary credential claims
- **Safe defaults** — `invalidAuthenticationSession` is a well-typed sentinel for unauthenticated state that can be safely checked without null handling
- **Server-side sessions** — `AuthenticationSessionService` manages session lifecycle in any cache backend, with JWT issuance and revocation support
- **Built-in JWT support** — `JwtAuthenticationHandler` and `JwtAuthenticationIssuer` for multi-issuer Bearer token validation
- **Built-in Basic support** — `BasicAuthenticationHandler` and `BasicAuthenticationIssuer` for username/password flows
- **Handler chaining** — `ChainedAuthenticationHandler` puts several handlers on one scheme, so `Bearer` can carry both a session JWT and a service's static token
- **API keys** — revocable, expiring, scoped machine credentials via `ApiKeyService`, with GitHub-style checksummed tokens that a malformed credential fails before any storage read
- **Audit logging** — bind one `AuditSink` and receive a typed, enveloped event for every security-relevant operation: login success, login failure, credential change, privilege change
- **Device metadata** — sessions record the IP, user agent and label they were established from, so a "your active sessions" list can tell one from another and audit events carry the origin
- **OTP/TOTP** — RFC 4226/6238 compliant HOTP and TOTP generation and validation, plus `otpauth://` URI generation for QR codes
- **Password strength** — zxcvbn-ts powered strength checking with HaveIBeenPwned integration
- **Password factors** — strength-validated, PBKDF2-hashed, rate-limited password factor lifecycle via `PasswordFactorService`
- **Email factors** — two-step email factor registration and verification via OTP code or magic link
- **Authenticator app factors** — TOTP/HOTP registration with QR code provisioning via `AuthenticatorFactorService`
- **Phone number factors** — two-step phone factor registration via `PhoneFactorService` (send the OTP out-of-band via SMS)
- **FIDO2/WebAuthn factors** — passkey/security-key registration and sign-in via `FidoFactorService` (built on [`fido2-lib`](https://www.npmjs.com/package/fido2-lib))
- **OpenID Connect factors** — sign-in, account linking, and refresh-token rotation via `OidcFactorService` (built on [`openid-client`](https://www.npmjs.com/package/openid-client)) with public-client support and verified-email auto-linking (or a per-provider `trustEmail` rule)
- **OAuth 2.0 factors** — non-OIDC sign-in (GitHub, Discord, Twitter/X, …) via `OAuth2FactorService` with an adapter interface that pairs cleanly with [`arctic`](https://www.npmjs.com/package/arctic)
- **MFA orchestration** — `MfaOrchestrator` runs the primary → challenge → secondary handoff on top of the per-factor services, with a swappable `'auth.session.mfa.required'` policy; per-method `issueFactorChallenge` responses include the code and recipient so the caller controls delivery
- **Step-up policies** — `DefaultRecentFactorPolicy` and `DefaultAssuranceLevelPolicy` gate sensitive operations on a recent re-auth or a NIST 800-63B-style AAL1/AAL2 check, with embedded `StepUpRequirement` hints so clients can drive the right re-auth flow
- **Account recovery** — `RecoveryOrchestrator` runs the forgot-password / MFA-recovery / unlock / full-recovery flow as a pure state machine on top of the per-factor services, gated by `'auth.recovery.allowed'`; recovery codes ship as a single-use, Argon2id-hashed backup factor via `RecoveryFactorService`; recovery sessions are opaque and structurally cannot authorise app endpoints
- **OAuth 2.1 authorization server**: the core of an authorization server for MCP clients such as claude.ai connectors and Claude Code: PKCE `S256` codes, rotating refresh tokens, Dynamic Client Registration, Client ID Metadata Documents, and RFC 8414 / RFC 9728 metadata, with tokens bound to one resource. The app owns the routes and the consent page
- **DI-friendly** — all classes are decorated with `@Injectable()` and designed for an injectkit container

## Usage

### Scheme-based dispatch

#### 1. Implement a handler for your scheme

```typescript
import { Injectable } from 'injectkit';
import { AuthenticationHandler, AuthenticationSession, invalidAuthenticationSession } from '@maroonedsoftware/authentication';
import { DateTime } from 'luxon';

@Injectable()
class MyJwtHandler implements AuthenticationHandler {
  async authenticate(scheme: string, value: string): Promise<AuthenticationSession> {
    const payload = await verifyJwt(value); // your JWT verification logic

    return {
      subject: payload.sub,
      sessionToken: payload.jti,
      issuedAt: DateTime.fromSeconds(payload.iat),
      lastAccessedAt: DateTime.now(),
      expiresAt: DateTime.fromSeconds(payload.exp),
      factors: [
        {
          method: 'password',
          methodId: payload.factorId,
          kind: 'knowledge',
          issuedAt: DateTime.fromSeconds(payload.iat),
          authenticatedAt: DateTime.fromSeconds(payload.iat),
        },
      ],
      claims: payload,
    };
  }
}
```

#### 2. Register the handler map in your DI container

```typescript
import { AuthenticationHandlerMap, AuthenticationSchemeHandler } from '@maroonedsoftware/authentication';

registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('bearer', MyJwtHandler);
registry.register(MyJwtHandler).useClass(MyJwtHandler).asSingleton();
registry.register(AuthenticationSchemeHandler).useClass(AuthenticationSchemeHandler).asSingleton();
```

#### 3. Resolve the authentication session

```typescript
const schemeHandler = container.get(AuthenticationSchemeHandler);

const session = await schemeHandler.handle('Bearer eyJhbGci...');
console.log(session.subject); // 'user-123'
console.log(session.claims); // { sub: 'user-123', ... }

// Missing or malformed header
const empty = await schemeHandler.handle(undefined);
console.log(empty === invalidAuthenticationSession); // true
```

---

### JWT authentication (multi-issuer Bearer)

Use `JwtAuthenticationHandler` when you want the package to handle Bearer token dispatch, with per-issuer validation logic plugged in via `JwtAuthenticationIssuer`.

```typescript
import {
  JwtAuthenticationHandler,
  JwtAuthenticationIssuerMap,
  JwtAuthenticationIssuer,
} from '@maroonedsoftware/authentication';
import type { JwtPayload } from 'jsonwebtoken';

@Injectable()
class MyIssuer extends JwtAuthenticationIssuer {
  // `parse` receives both the raw token and the (unverified) decoded payload.
  // Implementations MUST verify the signature against trusted key material
  // before trusting any claim in `payload`.
  async parse(token: string, payload: JwtPayload): Promise<AuthenticationSession> {
    const verified = jsonwebtoken.verify(token, MY_PUBLIC_KEY, { algorithms: ['RS256'], issuer: '...' }) as JwtPayload;
    return { subject: verified.sub!, sessionToken: verified.jti!, ... };
  }
}

// Register in DI
registry.register(MyIssuer).useClass(MyIssuer).asSingleton();
registry.register(JwtAuthenticationIssuerMap).useMap(JwtAuthenticationIssuerMap).set('https://auth.example.com', MyIssuer);
registry.register(JwtAuthenticationHandler).useClass(JwtAuthenticationHandler).asSingleton();

// Register as the bearer handler
registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('bearer', JwtAuthenticationHandler);
```

---

### Basic authentication

```typescript
import { BasicAuthenticationHandler, BasicAuthenticationIssuer } from '@maroonedsoftware/authentication';

@Injectable()
class MyBasicIssuer extends BasicAuthenticationIssuer {
  async verify(username: string, password: string): Promise<AuthenticationSession> {
    const user = await db.users.findByUsername(username);
    if (!user || !await bcrypt.compare(password, user.passwordHash)) {
      return invalidAuthenticationSession;
    }
    return { subject: user.id, sessionToken: crypto.randomUUID(), ... };
  }
}

registry.register(MyBasicIssuer).useClass(MyBasicIssuer).asSingleton();
registry.register(BasicAuthenticationHandler).useClass(BasicAuthenticationHandler).asSingleton();
registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('basic', BasicAuthenticationHandler);
```

---

### Chaining handlers on one scheme

`AuthenticationHandlerMap` holds one handler per scheme, but a scheme can carry more than one kind of credential. `Bearer` is the usual case: a session JWT for end users, plus a static token for a machine client such as an MCP server. Register `ChainedAuthenticationHandler` for the scheme and list the real handlers in an `AuthenticationHandlerChain`:

```typescript
import {
  AuthenticationHandlerChain,
  AuthenticationHandlerMap,
  ChainedAuthenticationHandler,
  JwtAuthenticationHandler,
} from '@maroonedsoftware/authentication';

registry.register(McpAuthenticationHandler).useClass(McpAuthenticationHandler).asSingleton();
registry.register(JwtAuthenticationHandler).useClass(JwtAuthenticationHandler).asSingleton();

// Registration order is try order — most specific first.
registry.register(AuthenticationHandlerChain).useArray(AuthenticationHandlerChain).push(McpAuthenticationHandler).push(JwtAuthenticationHandler);

registry.register(ChainedAuthenticationHandler).useClass(ChainedAuthenticationHandler).asSingleton();
registry.register(AuthenticationHandlerMap).useMap(AuthenticationHandlerMap).set('bearer', ChainedAuthenticationHandler);
```

An API key handler belongs **first** in the chain. Its prefix test costs no I/O, so a JWT falls
through without a database round trip, whereas a JWT handler asked about an API key has to decode
it first:

```typescript
import { ApiKeyAuthenticationHandler } from '@maroonedsoftware/authentication';

registry.register(AuthenticationHandlerChain).useArray(AuthenticationHandlerChain).push(ApiKeyAuthenticationHandler).push(JwtAuthenticationHandler);
```

To accept `Authorization: ApiKey sk_…` as well, add the scheme to `ApiKeyServiceOptions` and
register the handler directly — nothing else claims that scheme, so it needs no chain:

```typescript
registry.register(ApiKeyServiceOptions).useValue(new ApiKeyServiceOptions('sk', 32, undefined, undefined, undefined, ['bearer', 'apikey']));

registry
  .register(AuthenticationHandlerMap)
  .useMap(AuthenticationHandlerMap)
  .set('bearer', ChainedAuthenticationHandler)
  .set('apikey', ApiKeyAuthenticationHandler);
```

Each handler is tried in turn and the first session that is not `invalidAuthenticationSession` wins. A handler that does not recognise the credential returns the sentinel, so "not mine" and "mine but invalid" look the same to the chain — deliberately, so that no single member can confirm to a caller that a credential is genuinely invalid.

A handler that **throws** stops the chain and propagates. Handlers throw for misconfiguration, never for a bad credential, and an operator error must not be swallowed by the next handler returning the sentinel.

---

### Session management

`AuthenticationSessionService` stores sessions in a cache and issues JWTs that reference them. Revoking a session invalidates all tokens derived from it. Each session is stamped with a `familyId` so refresh-token rotation can detect token theft.

```typescript
import { AuthenticationSessionService } from '@maroonedsoftware/authentication';
import { DateTime } from 'luxon';

const sessionService = container.get(AuthenticationSessionService);

// Create a session after the user authenticates
const now = DateTime.utc();
const session = await sessionService.createSession(
  user.id,
  { plan: 'pro' },
  { issuedAt: now, authenticatedAt: now, method: 'password', methodId: user.passwordFactorId, kind: 'knowledge' },
);

// Issue a signed access token + single-use refresh token
const tokens = await sessionService.issueTokenForSession(session.sessionToken);
// tokens.accessToken  → "eyJhbGci..."
// tokens.refreshToken → "eyJhbGci..." (single-use, rotated via refreshSession)

// Validate a JWT and retrieve the session on subsequent requests
const { session, jwtPayload } = await sessionService.lookupSessionFromJwt(incomingJwt);

// Exchange a refresh token for a fresh pair (rotates the jti, marks the old one consumed)
const rotated = await sessionService.refreshSession(tokens.refreshToken!);

// Rotate the session on privilege change (e.g. after MFA step-up) — mints a new
// sessionToken, carries the familyId forward, deletes the old session, and
// records one `session.rotated` audit event naming both tokens.'
const stepUp = await sessionService.rotateSession(session.sessionToken, { acr: 'high', mfa_satisfied: true });

// Pass the factor just verified (a step-up's second factor, or one just enrolled) to record it on
// the new session in the same write, instead of calling updateSession afterwards. There is then no
// second call that can fail once the old session is gone, and no moment when the new session lacks it.
const enrolled = await sessionService.rotateSession(session.sessionToken, {}, undefined, device, totpFactor);

// Or, from a flow that may have a session or may not, rotate instead of updating in place.
// Without `rotate`, an existing session gains the factor on its current token, so any copy of
// that token gains it too.
const proven = await sessionService.createOrUpdateSession(session.sessionToken, user.id, {}, totpFactor, undefined, device, { rotate: true });
const provenTokens = await sessionService.issueTokenForSession(proven.sessionToken);

// Revoke (logout)
await sessionService.deleteSession(session.sessionToken);
```

**Rotate last.** A rotation writes to the cache, and once it returns the old token is gone. Do your own fallible work first (persisting the factor, any other database writes) and rotate as the final step of the request: a database transaction that rolls back afterwards cannot undo the cache write, and would leave the caller holding a new session that records a factor the database never kept. The same goes for `createOrUpdateSession(..., { rotate: true })`.

`lookupSessionFromJwt` (access tokens) and `refreshSession` (refresh tokens) both verify the token's `aud` against the audience the caller expects: the `expectedAudience` argument when given, and the `audience` configured on `AuthenticationSessionServiceOptions` otherwise. A token minted for a different audience (even with the same issuer and signing key) is rejected with a 401 and a `session.validation_failed` event with reason `audience_mismatch`, before the session is read. Leaving `audience` unset and passing no `expectedAudience` skips the check. `lookupSessionFromJwt` never accepts a refresh token as an access token (reason `refresh_token_presented`). An empty list accepts nothing, so an `expectedAudience` computed as `[]` refuses every token rather than skipping the check, and `AuthenticationSessionServiceOptions` throws when constructed with an empty or blank `audience`.

#### Sessions for one resource

A session can carry its own `audience`, fixed at creation and carried across rotation. Every token it issues is minted for that audience, and only a validation that asks for it accepts them. That is how a token issued to an OAuth client for one resource, such as an MCP server, is kept off every other route without per-route work.

```typescript
// The grant's session: its tokens carry aud = the resource.
const session = await sessionService.createSession(user.id, claims, factors, undefined, undefined, 'https://api.example.com/mcp');

// On the MCP route, ask for the resource. Everywhere else, pass nothing: the resource token is refused.
const { session: mcpSession } = await sessionService.lookupSessionFromJwt(bearer, false, 'https://api.example.com/mcp');

// A refresh endpoint passes the audiences it serves, and can bind the refresh to more than possession.
const tokens = await sessionService.refreshSession(refreshToken, ['https://api.example.com/mcp'], session => {
  if (session.claims.clientId !== presentedClientId) throw new Error('refresh token was issued to another client');
});
```

The `guard` runs after the refresh token's `jti` is claimed and the session loaded, and before new tokens are minted. What it throws propagates unchanged and the `jti` stays spent, so a stolen refresh token presented by the wrong client burns it and the legitimate client's next presentation trips family revocation.

#### Access-token lifetime

By default an access token lives as long as `expiresIn`, the same default a session gets, so a leaked access token is good for as long as the session would be. Set `accessTokenExpiresIn`, the sixth argument, to mint access tokens for less, and let the client renew them through `refreshSession`:

```typescript
new AuthenticationSessionServiceOptions(
  'https://auth.example.com',
  'https://api.example.com',
  Duration.fromObject({ days: 30 }), // expiresIn: session default
  Duration.fromObject({ days: 30 }), // refreshExpiresIn
  undefined, // refreshReuseGrace
  Duration.fromObject({ hours: 1 }), // accessTokenExpiresIn
);
```

Sessions and refresh tokens keep their own lifetimes; only the access JWT's `exp` changes, and `AuthenticationToken.expiresIn` reports it. `lookupSessionFromJwt` refuses the token once it is past `exp`, even while its session is alive, and a client that answers that 401 with a refresh gets a fresh access token for the same session.

A holder that is handed only an access token and never refreshes, such as a time-boxed guest pass, can be given a longer one per call: `issueTokenForSession(sessionToken, Duration.fromObject({ hours: 6 }))`. That lifetime applies to that one token; a later `refreshSession` goes back to the configured one.

#### What an access token carries

An access token is signed, not encrypted: whoever holds it can read it. The server never needs more than its `sessionToken`, because `lookupSessionFromJwt` returns the session itself, so the seventh argument, `accessTokenContent`, decides what else goes in:

| `accessTokenContent` | The token carries                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| unset                | `factors` and `claims` for an ordinary session. The `sessionToken` alone for a session with its own `audience` or an OAuth grant (`claims.oauth`) |
| `'session'`          | `factors` and `claims`, for every session                                                                                                         |
| `'reference'`        | The `sessionToken` alone, for every session                                                                                                       |
| `['plan', 'role']`   | Those `claims` only, without `factors`, for every session                                                                                         |

Set it to `'reference'` unless a client reads the token's claims, or list the ones it reads. Under the default, an ordinary session's claims are visible to its own client, so keep internal data out of them.

#### A session's expiry is fixed

A session ends at the `expiresAt` it was created with. `rotateSession` and `updateSession` carry it forward, so re-verifying a factor (a step-up) cannot keep a session alive: rotated 29 days into a 30-day session, it still ends a day later. The cache entry is rewritten with the time that is left as its TTL, and a session already past its expiry is refused with a 401. Pass `expiration` to either method to move `expiresAt` to `now + expiration` deliberately.

A refresh token expires with its session at the latest: its `exp` is the sooner of `refreshExpiresIn` and the session's `expiresAt`. `expiresIn` is therefore how long a sign-in lasts, however long `refreshExpiresIn` is. After extending a session with `updateSession`, issue new tokens: the refresh token the client holds keeps the earlier expiry.

#### Refresh-token rotation and theft detection

Refresh tokens are single-use JWTs that carry `kind: 'refresh'`, `jti`, `familyId`, and `sessionToken` claims. On `refreshSession`:

- The previous `jti` is marked consumed (`auth_refresh_consumed_{jti}` sentinel holding the claim time, with TTL = `max(remaining-token-lifetime, 60s)`).
- A new `jti` is minted for the same session.
- If a client ever presents a `jti` that is already consumed, **the token's session and every session rotated from it are revoked**. This is the theft signal — observe it via the `session.refresh_reuse_detected` audit event.

##### Reuse grace

Some clients present one refresh token twice without being compromised: MCP hosts that refresh in parallel, or a client retrying a refresh whose response it never received. Without a grace, that second presentation revokes the client's own session. Set `refreshReuseGrace` on `AuthenticationSessionServiceOptions` to allow it:

```typescript
new AuthenticationSessionServiceOptions(
  'https://auth.example.com',
  'https://api.example.com',
  Duration.fromObject({ days: 30 }),
  Duration.fromObject({ days: 30 }),
  Duration.fromObject({ seconds: 30 }), // refreshReuseGrace
  Duration.fromObject({ hours: 1 }), // accessTokenExpiresIn
);
```

With it set, each refresh keeps the pair it issued under `auth_refresh_result_{jti}` for the length of the grace. A reuse inside the window gets that same pair back and records `session.refresh_reuse_within_grace` instead of revoking. A reuse that arrives while the first refresh is still in flight waits up to about 2 seconds for its result. A reuse after the window, of a token consumed by an earlier version (whose sentinel holds no claim time), or one the session is gone for or the `guard` refuses, revokes the family as before. Unset, which is the default, every reuse revokes. Keep the window short: a stolen token replayed inside it gets the pair too.

A family is a chain of sessions, one per `rotateSession`. Each rotation records its successor once, under `auth_session_successor_{sessionToken}` with a `refreshExpiresIn` TTL, and theft revocation follows those links from the replayed token's session. Nothing in the chain is ever read, modified and rewritten, so concurrent refreshes and rotations cannot drop a session from it. The successor is claimed set-if-absent, so of two concurrent rotations of one session only one succeeds. The loser gets a 401, so a client that can double-submit a step-up should not treat that 401 as being signed out. A rotation that fails before it takes effect releases the claim and puts the old session back (unless its family was revoked meanwhile), so the session can still be rotated later. A theft revocation first sets `auth_refresh_family_revoked_{familyId}`. A rotation that links its new session and then finds that marker deletes the new session and fails, so a rotation racing the revocation cannot outlive it. Family records (`auth_refresh_family_{familyId}`) written by earlier versions are still read until they expire. Revocation also follows the chain from each session they list.

##### Signing out with a refresh token

A logout often arrives with an expired access token, so `lookupSessionFromJwt` cannot find the session to end. `revokeByRefreshToken` ends it from the refresh token the client still holds:

```typescript
const ended = await sessionService.revokeByRefreshToken(refreshToken);
// ended → { subject: 'user-123', sessionToken: '...', count: 1 }, or undefined
```

It verifies the token like `refreshSession` (signature, issuer, expiry, `kind: 'refresh'`, audience) but never claims or rotates its `jti`. It revokes the token's session and every session rotated from it with reason `'logout'`, then marks the family revoked, so neither a rotation in flight nor a reuse inside `refreshReuseGrace` brings it back. A token already spent by a refresh still ends its family. Only sessions of the token's own `sub` are touched. It never throws for a token it cannot act on: an expired, malformed, wrong-audience or already-revoked token returns `undefined` and changes nothing, so a logout endpoint can answer 204 either way.

#### Device metadata and session lists

A session records who and when. Pass a `device` block to record where from, and a "your active
sessions" screen becomes possible — without it, `getSessionsForSubject` returns rows a user cannot
tell apart.

```typescript
// At login. Both adapters carry these on their context already.
const session = await sessionService.createSession(user.id, claims, factor, undefined, {
  ipAddress: ctx.ipAddress,
  userAgent: ctx.userAgent,
  label: describeUserAgent(ctx.userAgent), // yours to compose; the package does not parse
});
```

Then project the list with `describeSession`, which flattens the block and converts every timestamp
to ISO 8601:

```typescript
import { describeSession } from '@maroonedsoftware/authentication';

const sessions = await sessionService.getSessionsForSubject(actorId);

return sessions.map(session => ({
  ...describeSession(session),
  isCurrent: session.sessionToken === currentSessionToken,
}));
```

`isCurrent` is yours because only you know the token the request arrived with.

Three things worth knowing:

- **It describes where the session began**, not where it was last used. That is what makes it useful
  on a revoke or a refresh, which arrive on a different request where the live context describes a
  different caller. A rotation carries it forward for the same reason; pass a new block to
  `rotateSession` to re-stamp deliberately.
- **A blank value is treated as absent.** Both adapters set `userAgent` to `''` when the header is
  missing, so without this every session would record an empty string rather than nothing.
- **The IP is not validated.** It is stored as given. If you write it to a typed column — Postgres
  `inet` rejects malformed input — validate it yourself.

The block also rides on every `session.*` audit event, so a sink writing an audit row gets it without
reading claims.

---

#### Observing the session lifecycle

Bind an `AuditSink` — see [Audit logging](#audit-logging). Every transition reports itself as a
`session.*` event carrying a common envelope, the factors, the claims, and an `actorId` wherever the
service knows one.

`AuthenticationSessionServiceOptions` previously took a fifth `hooks` argument. It has been removed;
the sink replaces it. Migration is mechanical:

| Hook                     | Event                                                               |
| ------------------------ | ------------------------------------------------------------------- |
| `onSessionCreated`       | `session.created`                                                   |
| `onSessionRefreshed`     | `session.refreshed` (`data.previousJti`)                            |
| `onSessionRevoked`       | `session.revoked` (`data.reason`)                                   |
| `onValidationFailed`     | `session.validation_failed` (`data.reason`), **now with `actorId`** |
| `onRefreshReuseDetected` | `session.refresh_reuse_detected`                                    |

Two things improve in the move. A rotation is one `session.rotated` event naming both tokens rather
than an uncorrelated created/revoked pair, and a validation failure carries the actor, so a consumer
no longer has to re-look-up the session to attribute the record.

---

### OTP / TOTP

```typescript
import { OtpProvider } from '@maroonedsoftware/authentication';

const otp = container.get(OtpProvider);

// Generate a secret for a user's authenticator app
const secret = otp.createSecret();

// Produce a QR-code URI
const uri = otp.generateURI(
  secret,
  { type: 'totp', algorithm: 'sha1', periodSeconds: 30, tokenLength: 6, counter: 0 },
  { issuer: 'MyApp', label: user.email },
);

// Validate a code submitted by the user
const valid = otp.validate(submittedCode, secret, { type: 'totp', periodSeconds: 30 });
```

For local development and integration tests, register `OtpProviderMock` in place of `OtpProvider`. It overrides `generate` to always return `'000000'` and `validate` to always return `true`, and logs a warning on every call so it can't slip into production unnoticed. Never wire it into a production container.

---

### Password strength

`PasswordStrengthProvider` wraps [zxcvbn-ts](https://zxcvbn-ts.github.io/zxcvbn/) with the English dictionary, common adjacency graphs, and a [HaveIBeenPwned](https://haveibeenpwned.com/) leak matcher. Scores range from 0 (very weak) to 4 (very strong); a score of 3 or higher is considered acceptable.

```typescript
import { PasswordStrengthProvider } from '@maroonedsoftware/authentication';

const strength = container.get(PasswordStrengthProvider);

// Non-throwing check — pass user-specific context (email, name, etc.) so zxcvbn
// can penalise obvious substitutions like "alice123" for user "alice".
const result = await strength.checkStrength(password, user.email, user.name);
// result.valid    → boolean (score >= 3)
// result.score    → 0–4
// result.feedback → { warning: string, suggestions: string[] }

// Throwing check — throws HTTP 400 with
// { password: feedback.warning, suggestions: feedback.suggestions } when score < 3
await strength.ensureStrength(password, user.email);
```

To override the policy (e.g. raise the threshold or swap the matcher), subclass `PasswordStrengthProvider` and register your subclass in the DI container — `PasswordFactorService` resolves the base class.

---

### PKCE state storage

`PkceProvider` is cache-backed storage for the OAuth 2.0 [PKCE](https://datatracker.ietf.org/doc/html/rfc7636) flow. It binds an arbitrary string `value` (a redirect URL, upstream auth params, a transaction id, etc.) to the code challenge a client sent at the start of an authorization flow, so the matching verifier can later retrieve it at the token endpoint. Entries are namespaced under the `pkce_` cache key prefix and expire automatically via the cache TTL.

Each method comes in two forms — `*Challenge` takes the SHA-256/base64url challenge, `*Verifier` takes the verifier and derives the challenge for you (using `pkceCreateChallenge` from `@maroonedsoftware/encryption`).

```typescript
import { PkceProvider } from '@maroonedsoftware/authentication';
import { pkceCreateChallenge, pkceCreateVerifier } from '@maroonedsoftware/encryption';
import { Duration } from 'luxon';

const pkce = container.get(PkceProvider);

// --- Authorization step (client → /authorize) ---
// The client generates a verifier and challenge, sends the challenge to us
const codeChallenge = ctx.query.code_challenge;
await pkce.storeChallenge(codeChallenge, JSON.stringify({ redirectUrl, scope }), Duration.fromObject({ minutes: 10 }));

// --- Token step (client → /token) ---
// The client sends back the verifier (parsed request body lives on ctx.parsedBody)
const { code_verifier } = ctx.parsedBody as { code_verifier: string };
const stateJson = await pkce.takeVerifier(code_verifier); // atomic read-and-delete: single-use
if (!stateJson) throw httpError(400);
```

Use `takeVerifier` / `takeChallenge` to consume an entry. A `getVerifier` followed by `deleteVerifier` is not atomic, and two concurrent token requests can both pass the `get`.

If you control both halves of the pair (e.g. issuing your own download links), use `storeVerifier` / `takeVerifier` and skip the manual `pkceCreateChallenge` call.

---

### Password factors

`PasswordFactorService` handles the full lifecycle of password-based factors: PBKDF2-SHA512 hashing, reuse prevention against the last 10 passwords, and rate-limited verification (via an injected `RateLimiterCompatibleAbstract`). Strength validation is delegated to an injected `PasswordStrengthProvider` (zxcvbn + HaveIBeenPwned by default) — register your own implementation to override the policy.

```typescript
import { PasswordFactorService } from '@maroonedsoftware/authentication';

const passwordFactors = container.get(PasswordFactorService);

// Create a new factor (validates strength, throws 409 if one already exists)
const factor = await passwordFactors.createPasswordFactor(user.id, password);

// Verify on sign-in (rate-limited; throws 401 on bad credentials, 429 if rate-limited).
// A missing factor, an inactive one, and a wrong password are the same 401 (`invalid_credentials`);
// `reset_password` is answered only when the password was right.
// Returns the verified factor (use `.id` to record which factor satisfied authentication).
const verified = await passwordFactors.verifyPassword(user.id, submittedPassword);

// Replace the password (validates strength, rejects reuse of the last 10)
const updated = await passwordFactors.updatePasswordFactor(user.id, newPassword);

// Change password and clear the `needsReset` flag
const changed = await passwordFactors.changePassword(user.id, newPassword);

// Remove the factor
await passwordFactors.deleteFactor(user.id);
```

**A changed password signs everyone else out.** `updatePasswordFactor`, `changePassword`, and `deleteFactor` revoke the actor's sessions with reason `'credential_change'` when an `AuthenticationSessionService` is bound, so whoever signed in with the old password loses access. That includes the session making the request, so on a "change my password" route name it and it stays signed in:

```typescript
await passwordFactors.updatePasswordFactor(user.id, newPassword, false, { keepSessionToken: session.sessionToken });
```

Pass `{ revokeSessions: false }` to leave every session alive. Each revocation records `password.sessions_revoked`; with no session service bound, nothing is revoked and `password.sessions_not_revoked` is recorded instead.

For sign-up flows that collect a password before the actor record exists, use the two-step registration flow instead. `registerPasswordFactor` validates strength, hashes the password, and stages it in the cache for 10 minutes; `createPasswordFactorFromRegistration` binds it to an actor:

```typescript
// Step 1: stage the password (e.g. while the user is also verifying their email).
// Idempotent — `alreadyRegistered` is true when a pending registration was
// already cached for the same password.
const { registrationId, expiresAt, alreadyRegistered } = await passwordFactors.registerPasswordFactor(password);

// Step 2: once the actor record exists, bind the cached hash to it.
const factor = await passwordFactors.createPasswordFactorFromRegistration(user.id, registrationId);
```

---

### Email factors

```typescript
import { EmailFactorService } from '@maroonedsoftware/authentication';

const emailFactors = container.get(EmailFactorService);

// --- Registration ---

// Step 1: generate a code and cache the registration. Idempotent — `alreadyRegistered`
// is true when a pending registration was already cached, so the caller can skip
// re-sending the email and avoid spamming the user during the registration window.
const { registrationId, code, expiresAt, alreadyRegistered } = await emailFactors.registerEmailFactor(
  'user@example.com',
  'code', // or 'magiclink'
);
if (!alreadyRegistered) {
  await mailer.sendOtp(user.email, code);
}

// Step 2: user submits the code; persist the factor
const factor = await emailFactors.createEmailFactorFromRegistration(user.id, registrationId, submittedCode);

// --- Challenge (sign-in) ---

// Step 1: send a challenge. Idempotent per method — `alreadyIssued` is true when a
// pending challenge of *this* method was already cached, so the caller can skip
// re-sending the email. Each method has its own slot, so an OTP and a magic link can
// be pending for the same factor at once and neither shadows the other.
const { email, challengeId, code, alreadyIssued } = await emailFactors.issueEmailChallenge(user.id, factor.id, 'code');
if (!alreadyIssued) {
  await mailer.sendOtp(email, code);
}

// Step 2: user submits the code. Returns the verified factor; throws 401 if the
// factor has been deleted or deactivated since the challenge was issued.
// Pass the expected method on a route that serves only one flow — a magic link
// callback, say — and a challenge issued under the other method is refused with a
// 404 before the code is checked, without consuming a verification attempt.
const verifiedFactor = await emailFactors.verifyEmailChallenge(challengeId, submittedCode, 'code');
```

`registerEmailFactor` rejects the request before issuing a code when:

- the email format is invalid (HTTP 400),
- the email is rejected by the `email.allowed` policy via `PolicyService` (HTTP 400 — invalid format or domain on the configured deny list, e.g. disposable mail providers),
- `EmailFactorRepository.isDomainInviteOnly(domain)` returns `true` (HTTP 403 — implement this to gate registration to allow-listed domains, e.g. workspaces that require an invite),
- an active factor already exists for the email (HTTP 409).

#### Limits on guessing codes

Email and phone codes share two limits, both counted before the code is checked, so parallel guesses cannot get past them:

- Five wrong codes (`maxVerificationAttempts`) destroy a challenge or a registration. The fifth answers HTTP 429 with `{ code: 'too many attempts' }`.
- Twenty wrong codes in an hour (`maxAttemptsPerWindow`, `attemptWindow`) for one factor, or for one address or number being registered, refuse further codes with HTTP 429 without checking them. Requesting a new code does not reset this count. Correct codes are not counted, and magic links are exempt.

The second limit means that someone who keeps requesting codes for an address and guessing wrong can block code sign-in to it for up to an hour. Rate-limit the route that issues codes, and offer another way to sign in.

A code is valid only for the challenge it was sent with. Re-using a `registrationId` with a different address or method sends a new code and voids the old one.

For the magic link flow, after the server has verified the link, return the page produced by `HtmlRedirectProvider.getRedirectHtml(redirectUrl)` instead of an HTTP redirect. The inline script defers navigation until `window.onload`, which sidesteps mail-client URL pre-fetchers (Outlook Safe Links, Gmail/Apple Mail link scanners, corporate proxies) that would otherwise burn the one-time token before the user clicks. The returned `nonce` must be echoed in a `Content-Security-Policy: script-src 'nonce-<nonce>'` header on the same response.

```typescript
import { HtmlRedirectProvider } from '@maroonedsoftware/authentication';
registry.register(HtmlRedirectProvider).useClass(HtmlRedirectProvider).asSingleton();

const htmlRedirect = container.get(HtmlRedirectProvider);
const { html, nonce } = htmlRedirect.getRedirectHtml(new URL('https://app.example.com/welcome'));
ctx.set('Content-Security-Policy', `script-src 'nonce-${nonce}'`);
ctx.body = html;
```

`HtmlRedirectProvider` is independent of the email factor service. The other intended use is the **OIDC `completeAuthorization` redirect**: once the IdP callback handler has exchanged the code for tokens and resolved `result.kind`, render the post-sign-in landing page (or the `redirectAfter` URL persisted in the authorization state) via `getRedirectHtml` rather than a `Location` redirect. That keeps the destination off any link-prefetching crawler that might follow the IdP's callback URL, and ensures the browser actually executes your app page's load handlers instead of receiving a body-less 302.

```typescript
// OIDC callback handler — after completeAuthorization has issued the session
const landing = new URL(result.redirectAfter ?? '/welcome', 'https://app.example.com');
const { html, nonce } = htmlRedirect.getRedirectHtml(landing);
ctx.set('Content-Security-Policy', `script-src 'nonce-${nonce}'`);
ctx.body = html;
```

Any other "redirect after a non-idempotent side effect" flow is fair game too — the provider takes nothing besides the destination URL.

---

### Authenticator app factors (TOTP/HOTP)

`AuthenticatorFactorService` manages the full lifecycle of authenticator app (TOTP/HOTP) factors. The secret is stored encrypted via `EncryptionProvider` and is never persisted in plaintext.

#### Registration

```typescript
import { AuthenticatorFactorService } from '@maroonedsoftware/authentication';

const authenticatorFactors = container.get(AuthenticatorFactorService);

// Step 1: generate a secret and QR code, cache the pending registration.
// `binding` ties it to this session (see "Binding a setup to a session"):
// a repeat call with the same binding gets `alreadyRegistered: true` and the
// cached secret/uri (qrCode rebuilt from uri), so the same QR code can be
// re-rendered without invalidating the secret the user may have scanned.
// Any other call supersedes the open registration, whose id then answers 404.
const binding = sessionDigest(ctx); // any opaque per-session string
const { registrationId, secret, uri, qrCode, expiresAt, alreadyRegistered } = await authenticatorFactors.registerAuthenticatorFactor(
  user.id,
  'Personal phone',
  undefined, // OTP options
  undefined, // registrationId
  binding,
);
// Display qrCode (a data URL) to the user so they can scan it into their authenticator app.
// secret is also returned for manual entry.
// The optional second argument (`label`) is stored on the AuthenticatorFactor
// and surfaced wherever the actor's factors are listed.

// Step 2: user enters the code from their app; verify it and persist the factor
const factor = await authenticatorFactors.createAuthenticatorFactorFromRegistration(user.id, registrationId, submittedCode, binding);
```

You can override OTP algorithm defaults per registration:

```typescript
await authenticatorFactors.registerAuthenticatorFactor(user.id, undefined, {
  type: 'totp',
  algorithm: 'sha256',
  periodSeconds: 60,
  tokenLength: 8,
  counter: 0,
});
```

#### Binding a setup to a session

An actor has at most one open authenticator setup and one open passkey setup. Every session of the account shares the actor, so the actor alone cannot say which session started the open setup, and handing its secret (or attestation challenge) to whichever session asks would let a second session read the first one's TOTP seed. So a setup is resumed only for the caller that started it:

- **With a `binding`** (an opaque string such as a digest of the session token): a call with the same binding resumes the open setup; a call with another binding, or with none, supersedes it and issues a fresh secret. Only the binding's SHA-256 is cached.
- **Without a binding**, only a caller naming the setup by its own `registrationId` resumes it (and only a setup started without a binding). An id-less call with no binding always gets a fresh secret and `alreadyRegistered: false`.

A registration completes once. For email, phone, authenticator, and passkey factors alike, a valid proof spends the registration before the factor is created: of two concurrent completions one creates a factor and the other is refused (HTTP 404, or 401 for a passkey). If your repository's `createFactor` then fails, the user starts a new registration.

Completion takes the same binding as its last argument: `createAuthenticatorFactorFromRegistration(actorId, registrationId, code, binding)` and `createFidoFactorFromRegistration(actorId, registrationId, credential, binding)`. A setup started with a binding is refused with HTTP 400 `{ binding: 'invalid binding' }` when the binding is missing or different, before the code or attestation is checked. A setup started without one, including one cached by a release that had no bindings, completes as before.

Before this, an id-less start returned the open setup's secret to any session on the account. That is no longer the default and there is no option to restore it: a flow that relied on it to re-show the QR code passes a binding instead.

#### Verification (sign-in)

```typescript
// Returns the verified factor. Throws HTTP 401 when the factor doesn't exist,
// is inactive, or the code is invalid, and HTTP 429 after five wrong codes in the
// window. A code is accepted once, whether TOTP or HOTP.
const factor = await authenticatorFactors.validateFactor(user.id, factorId, submittedCode);
```

#### Deletion

```typescript
await authenticatorFactors.deleteFactor(user.id, factorId);
```

---

### Phone number factors

`PhoneFactorService` handles two-step phone number factor registration and sign-in challenges. Each step generates a TOTP `code` that your application sends out-of-band (e.g. via SMS) — the service returns the code so the caller can hand it to its SMS provider. The actor is bound at registration completion time, not at registration start, so the same flow drives sign-up (no actor exists yet), profile updates, and recovery. Both registration and sign-in challenges are idempotent: re-calling them returns the existing pending payload with `alreadyRegistered`/`alreadyIssued: true` so the caller can skip a duplicate SMS send.

```typescript
import { PhoneFactorService } from '@maroonedsoftware/authentication';

const phoneFactors = container.get(PhoneFactorService);

// --- Registration ---

// Step 1: cache a pending registration and get a code to SMS. `alreadyRegistered`
// is true when a pending registration was already cached — skip the SMS to avoid duplicates.
const { registrationId, code, alreadyRegistered } = await phoneFactors.registerPhoneFactor('+12025550123');
if (!alreadyRegistered) {
  await sms.send('+12025550123', `Your code is ${code}`);
}

// Step 2: user submits the code; verify it, bind to an actor, and persist the factor
const factor = await phoneFactors.createPhoneFactorFromRegistration(user.id, registrationId, submittedCode);

// --- Sign-in challenge ---

// Step 1: emit a fresh code for an existing active factor
const { phone, challengeId, code: signInCode, alreadyIssued } = await phoneFactors.issuePhoneChallenge(user.id, factor.id);
if (!alreadyIssued) {
  await sms.send(phone, `Your sign-in code is ${signInCode}`);
}

// Step 2: verify the code the user submitted; returns the verified factor
const verifiedFactor = await phoneFactors.verifyPhoneChallenge(challengeId, submittedCode);
```

---

### FIDO2 / WebAuthn factors

`FidoFactorService` handles passkey and security-key flows on top of [`fido2-lib`](https://www.npmjs.com/package/fido2-lib). Relying party identifiers (`rpId`, `rpOrigin`, `rpName`, `rpIcon`) come from `FidoFactorServiceOptions` by default and can be overridden per call, so a single service instance serves a primary host out of the box and still fronts multiple hosts when callers supply overrides. Both registration and sign-in are two-step: the server emits a challenge, caches the expectations for `FidoFactorServiceOptions.timeout` (5 minutes by default), and verifies the browser's response in step two.

```typescript
import { FidoFactorService } from '@maroonedsoftware/authentication';

const fidoFactors = container.get(FidoFactorService);

// --- Registration ---

// Step 1: emit an attestation challenge to the browser. With a `binding`,
// `alreadyRegistered` is true when this session's registration is still open:
// reuse the same payload so back-to-back calls don't re-prompt the authenticator.
// See "Binding a setup to a session" under authenticator factors.
const { registrationId, attestation, alreadyRegistered } = await fidoFactors.registerFidoFactor(user.id, {
  userName: user.email,
  userDisplayName: user.name,
  binding,
});
// Send `attestation` to the browser; client decodes `attestation.challenge`
// and `attestation.user.id` from base64 to ArrayBuffers, calls
// navigator.credentials.create({ publicKey: attestation }), and posts the
// resulting credential back along with the `registrationId`.

// Step 2: verify the attestation and persist the factor
const factor = await fidoFactors.createFidoFactorFromRegistration(user.id, registrationId, credential, binding);

// --- Authorization (sign-in) ---

// Step 1: emit an assertion challenge — `allowCredentials` is populated from
// the actor's active factors, so the browser only prompts for ones they have.
// Pass a specific `factorId` to scope the challenge to that one factor; pass
// `undefined` to allow any of the actor's active factors.
const { challengeId, assertion, alreadyIssued } = await fidoFactors.createFidoAuthorizationChallenge(user.id, undefined);
// Client decodes `assertion.challenge` and each `assertion.allowCredentials[].id`
// to ArrayBuffers, calls navigator.credentials.get({ publicKey: assertion }),
// and posts back along with the `challengeId`.

// Step 2: verify the signature and bump the stored counter. Returns the verified factor.
const verifiedFactor = await fidoFactors.verifyFidoAuthorizationChallenge(challengeId, credential);
```

Missing or expired registrations and challenges throw HTTP 404 with `{ registrationId: 'not found' }` or `{ challengeId: 'not found' }`. A registration belongs to the actor that started it: completing it as another actor throws HTTP 400 with `{ actorId: 'invalid actor' }`, and passing another actor's `registrationId` to `registerFidoFactor` throws HTTP 400 with `{ registrationId: 'invalid registration' }` (the same holds for `registerAuthenticatorFactor`). Failed attestations and assertions throw HTTP 401 with a `WWW-Authenticate: Bearer error="invalid_credentials"` header. When the credential id submitted at sign-in does not match a known active factor for the actor — or the credential does not belong to the factor that was scoped at issue time — `verifyFidoAuthorizationChallenge` throws HTTP 401 with `error="invalid_factor"` instead. The original `fido2-lib` error is attached as the cause and the raw inputs as internal details for logging.

---

### OpenID Connect factors

`OidcFactorService` orchestrates SSO sign-in, account linking, and refresh-token rotation against any OpenID Connect provider — Google, Microsoft, LinkedIn, Apple, etc. The id_token is validated end-to-end (signature against the provider's JWKS, `iss` / `aud` / `exp`, `nonce`, and PKCE) by `openid-client`.

Providers come from an `OidcProviderSource`, which `OidcProviderRegistry` consults on every lookup. `OidcProviderRegistryConfig` is the static source: a list built once at bootstrap. Implement your own source to read providers from a database or settings store, and they appear, change, and disappear without a restart. Discovery (`.well-known/openid-configuration`) is lazy and cached per provider, keyed by a fingerprint of the issuer, client id, client secret, and `allowInsecureIssuer`, so a rotated secret rediscovers on the next lookup. Public clients (mobile, SPA) are supported by omitting `clientSecret`, and PKCE is mandatory in that mode.

A provider's `name` is stored on every factor created through it. Renaming a provider orphans those factors, so treat the name as a permanent slug.

```typescript
import {
  OidcFactorService,
  OidcProviderRegistry,
  OidcProviderRegistryConfig,
  OidcProviderSource,
  OidcActorEmailLookup,
} from '@maroonedsoftware/authentication';

// Wire providers via DI, sourced from AppConfig. Keep clientSecret out of code.
// The static list is registered under the OidcProviderSource token.
registry.registerValue(
  OidcProviderSource,
  new OidcProviderRegistryConfig([
    {
      name: 'google',
      issuer: new URL('https://accounts.google.com'),
      clientId: config.google.clientId,
      clientSecret: config.google.clientSecret,
      scopes: ['openid', 'profile', 'email'],
      redirectUri: new URL('https://app.example.com/auth/google/callback'),
      authorizeParams: { access_type: 'offline', prompt: 'consent' }, // needed for Google to issue a refresh token
      persistRefreshToken: true,
    },
  ]),
);
registry.register(OidcProviderRegistry).useClass(OidcProviderRegistry).asSingleton();
registry.register(OidcFactorService).useClass(OidcFactorService).asSingleton();

// Bridge OIDC sign-in to your existing account store. The lookup decides what
// counts as an "existing account with this email" — typically your email-factor
// table — and returns the actorId so OidcFactorService can auto-link.
@Injectable()
class MyEmailLookup extends OidcActorEmailLookup {
  constructor(private readonly emails: EmailFactorRepository) {
    super();
  }
  async findActorByEmail(email: string) {
    const factor = await this.emails.lookupFactor(email);
    return factor?.active ? factor.actorId : undefined;
  }
}
registry.register(OidcActorEmailLookup).useClass(MyEmailLookup).asSingleton();

const oidc = container.get(OidcFactorService);

// Step 1 — redirect the browser to the IdP
const { url } = await oidc.beginAuthorization({
  provider: 'google',
  intent: 'sign-in',
  redirectAfter: '/welcome',
});
ctx.redirect(url.toString());

// Step 2 — handle the callback
const result = await oidc.completeAuthorization({ params: Object.fromEntries(new URL(ctx.href).searchParams) });
switch (result.kind) {
  case 'signed-in':
  case 'linked':
    // A link keeps the caller's current session; a sign-in issues one for result.actorId
    if (result.intent === 'sign-in') {
      // Issue a session for result.actorId
    }
    break;
  case 'stepped-up':
    // Only for intent: 'step-up'. Judge result.profile.amr / acr / authTime; nothing was linked.
    break;
  case 'new-user':
    if (result.emailConflict) {
      // An account with this email already exists but the IdP didn't claim it
      // verified — show "sign in to your existing account first to link this provider".
      break;
    }
    // Show a sign-up form, then call createFactorFromAuthorization with the new actorId.
    await oidc.createFactorFromAuthorization(newActorId, result.authorizationId);
    break;
}
```

**Caller responsibilities.** The service holds no browser state, so it cannot tell which browser started a flow. The app must enforce three things:

- **Bind `state` to the browser.** `completeAuthorization` trusts whichever stored state record the callback's `state` names (the PKCE verifier and nonce live in that record, so they do not help). Keep the `state` returned by `beginAuthorization` in a cookie or session for that browser, and refuse a callback whose `state` that browser did not start. Otherwise an attacker can begin a `link` for their own account and send the IdP URL to a victim, whose identity then gets linked to the attacker's account. The same flow allows login CSRF on `sign-in`.
- **Check the actor.** On `stepped-up` and `linked` results, confirm that `result.actorId` is the actor of the current session.
- **Allow-list `redirectAfter`.** It is returned as given and never validated, so redirecting to it unchecked is an open redirect. Only its length is bounded: `beginAuthorization` refuses one longer than `maxRedirectAfterLength` on `OidcFactorServiceOptions` or `OAuth2FactorServiceOptions` (2048 by default) with a 400, since it is cached with every state record.

```typescript
const { url, state } = await oidc.beginAuthorization({ provider: 'google', intent: 'link', actorId });
ctx.cookies.set('oidc_state', state, { httpOnly: true, secure: true, sameSite: 'lax' });

// On the callback, before completeAuthorization:
if (!ctx.query.state || ctx.query.state !== ctx.cookies.get('oidc_state')) throw httpError(400);
```

**Account linking.** Pass `intent: 'link'` and an existing `actorId` on `beginAuthorization` to attach an additional provider to a signed-in user. Every result carries the `intent` the flow began with. When the provider identity already belongs to a different account, `completeAuthorization` throws a 409 and records `oidc.link.rejected` with reason `subject_taken`, rather than signing the caller in as that other account. An identity already on the linking account answers `signed-in` with `intent: 'link'`.

**Per-request authorize parameters.** Pass `authorizeParams` on `beginAuthorization` to send `login_hint`, `max_age`, `prompt`, or `acr_values` for this request only. They are merged over the provider's configured `authorizeParams` and win on a conflict; other keys are ignored, so the request cannot override `state`, `nonce`, PKCE, `redirect_uri`, or `scope`. When the effective request carries `max_age` (from either side), it is kept with the state record and `completeAuthorization` passes it to openid-client's code grant, which requires `auth_time` in the id_token and rejects one older than `max_age` seconds. A `max_age` that is not a non-negative integer is a 400.

```typescript
await oidc.beginAuthorization({
  provider: 'acme',
  intent: 'sign-in',
  authorizeParams: { login_hint: 'pat@acme.example', prompt: 'login' },
});
```

**Authentication claims.** `OidcProfile` carries the IdP's `amr` (as `string[]`, non-string entries dropped), `acr`, and `auth_time` (as a UTC `DateTime` on `authTime`), read from the merged id_token and userinfo claims. Each is `undefined` when the IdP sends none or a malformed value. The raw values stay on `rawClaims`.

**Step-up through the IdP.** Pass `intent: 'step-up'` with the signed-in `actorId`, typically with `authorizeParams: { max_age: 0 }`, to make the user re-authenticate at the IdP. `completeAuthorization` answers `kind: 'stepped-up'` when the returned `(provider, subject)` is a factor of that actor, with a fresh profile to judge (`amr`, `acr`, `authTime`). It never links, auto-links, creates, or updates a factor, and never stages a new user. An identity that is not a factor of the actor is a 403 recorded as `oidc.step_up.rejected` with reason `not_linked`; a success records `oidc.stepped_up`.

```typescript
await oidc.beginAuthorization({ provider: 'acme', intent: 'step-up', actorId, authorizeParams: { max_age: 0 } });
```

**Auto-link by verified email.** When sign-in finds no `(provider, subject)` mapping but the IdP returns a verified email matching an existing actor (via `OidcActorEmailLookup`), the service auto-creates the factor on that actor and returns `kind: 'linked'`. Unverified-email matches do **not** auto-link — they return `kind: 'new-user'` with `emailConflict` set so the UI can require sign-in to the existing account before linking.

**Vouching for a provider's addresses.** Many enterprise IdPs (Entra ID among them) omit `email_verified`, so their users never auto-link. Set `trustEmail` on the provider config to decide instead: it receives the `OidcProfile` and answers `true` to trust the address (auto-link to the matching actor) or `false` to treat it as unverified (a match becomes `emailConflict`). It replaces `email_verified` for that provider rather than adding to it, so return `profile.emailVerified === true` as a fallback if you want the IdP's word too. It is asked only on a sign-in with no existing `(provider, subject)` factor and an email on the profile. A hook that throws fails `completeAuthorization` with that error. `oidc.linked.auto` and `oidc.link.rejected` (`unverified_email`) carry `emailTrust: 'provider' | 'email_verified'` saying which rule decided.

```typescript
{
  name: `org:${org.id}`,
  // ...
  // Trust only addresses in domains this organization proved by DNS.
  trustEmail: async profile => verifiedDomains.has(profile.email?.split('@')[1]?.toLowerCase() ?? ''),
}
```

**Refresh tokens.** Set `persistRefreshToken: true` on the provider config to envelope-encrypt and persist the refresh token (via `@maroonedsoftware/encryption`). Call `oidc.refreshAccessToken(actorId, factorId)` later for a fresh access token; rotated refresh tokens are re-encrypted automatically. Refresh tokens are dropped for public clients regardless of the flag, since safe handling requires DPoP or a backend proxy that this package doesn't implement.

**Local development against an http IdP.** Set `allowInsecureIssuer: true` on the provider config to permit an `http://` issuer URL (e.g. a docker-compose Keycloak on `http://localhost`). This wires `openid-client`'s `allowInsecureRequests` execute hook into discovery. A warning is logged whenever the flag is enabled — including on `https://` issuers where it has no effect — so it doesn't get left on by accident. **Never enable in production.**

---

### OAuth 2.0 factors (non-OIDC)

`OAuth2FactorService` covers providers that expose OAuth 2.0 but not full OpenID Connect — GitHub, Discord, Twitter/X, etc. The public surface mirrors the OIDC service so callback handling can be shared, but the underlying provider client is supplied as an adapter (typically wrapping an [`arctic`](https://www.npmjs.com/package/arctic) provider) plus a provider-specific `fetchProfile` that resolves the access token to a normalized profile.

`arctic` is not a dependency of this package. Install it in your app to follow the example below:

```bash
pnpm add arctic
```

```typescript
import { GitHub } from 'arctic';
import {
  OAuth2FactorService,
  OAuth2ProviderRegistry,
  OAuth2ProviderRegistryConfig,
  OAuth2ProviderClient,
  OAuth2Tokens,
  OAuth2ActorEmailLookup,
} from '@maroonedsoftware/authentication';

// Adapt an arctic provider to OAuth2ProviderClient
const github = new GitHub(config.github.clientId, config.github.clientSecret, 'https://app.example.com/auth/github/callback');
const githubClient: OAuth2ProviderClient = {
  createAuthorizationURL: (state, _codeVerifier, scopes) => github.createAuthorizationURL(state, scopes),
  validateAuthorizationCode: async code => {
    const tokens = await github.validateAuthorizationCode(code);
    return {
      accessToken: tokens.accessToken(),
      refreshToken: tokens.hasRefreshToken() ? tokens.refreshToken() : undefined,
      // arctic returns a native Date — convert to Luxon at the adapter boundary
      expiresAt: tokens.hasRefreshToken() ? DateTime.fromJSDate(tokens.accessTokenExpiresAt()) : undefined,
    } satisfies OAuth2Tokens;
  },
};

registry.registerValue(
  OAuth2ProviderRegistryConfig,
  new OAuth2ProviderRegistryConfig([
    {
      name: 'github',
      client: githubClient,
      scopes: ['read:user', 'user:email'],
      usesPKCE: false, // GitHub does not support PKCE
      fetchProfile: async accessToken => {
        const [user, emails] = await Promise.all([
          fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${accessToken}` } }).then(r => r.json()),
          fetch('https://api.github.com/user/emails', { headers: { Authorization: `Bearer ${accessToken}` } }).then(r => r.json()),
        ]);
        const primary = emails.find((e: { primary: boolean }) => e.primary);
        return {
          subject: String(user.id),
          email: primary?.email,
          emailVerified: primary?.verified === true,
          name: user.name ?? user.login,
          picture: user.avatar_url,
          rawProfile: { user, emails },
        };
      },
    },
  ]),
);
registry.register(OAuth2ProviderRegistry).useClass(OAuth2ProviderRegistry).asSingleton();
registry.register(OAuth2FactorService).useClass(OAuth2FactorService).asSingleton();

const oauth2 = container.get(OAuth2FactorService);
const { url } = await oauth2.beginAuthorization({ provider: 'github', intent: 'sign-in' });
// ...callback handling identical in shape to the OIDC service above.
```

**PKCE.** Set `usesPKCE: true` for providers that support it (Google in OAuth-2.0-only mode, Twitter/X, etc.) and the service generates a verifier per request, passing it to both `createAuthorizationURL` and `validateAuthorizationCode`. Set `false` for providers that don't (GitHub).

**Email verification semantics.** Unlike OIDC, most OAuth 2.0 providers don't expose an `email_verified` flag — the adapter is responsible for resolving it (e.g. GitHub's `/user/emails` returns a `verified` boolean per address). Default `emailVerified: false` rather than `undefined` if the provider gives no signal; the auto-link rules treat anything other than explicit `true` as unverified.

**Refresh tokens.** Same opt-in mechanism as OIDC: set `persistRefreshToken: true` and provide a `refreshAccessToken` method on the adapter. Rotated tokens are re-encrypted automatically.

### MFA orchestration

`MfaOrchestrator` coordinates the handoff between a primary factor and a
secondary factor. It sits on top of the per-factor services
(`PhoneFactorService`, `EmailFactorService`, …) and asks the
`'auth.session.mfa.required'` policy whether a second factor is needed.

The orchestrator is a pure state machine — it does not mint sessions or shape
wire responses. `issueOrChallenge` and `completeMfa` return structured data
(`IssueOrChallengeResult` and `CompleteMfaResult`), and the caller is
responsible for issuing tokens via `AuthenticationSessionService` and
translating the outcome to its own HTTP contract.

The default `DefaultMfaRequiredPolicy` requires MFA when at least one of the
actor's available factors qualifies as a viable second factor. A factor
disqualifies if it's a knowledge factor (a second password adds no MFA
value), if it's the exact same instance just used as primary
(`methodId` matches), or if it's an `email`/`oidc` factor whose method
matches the primary's (different inboxes or different IdPs are not treated as
meaningfully separate authenticators by default). Possession factors backed
by physical devices — `fido`, `phone`, `authenticator` — qualify as a
second factor even when the primary used the same method, as long as the
`methodId` differs (e.g. two FIDO keys, two phones). Subclass to layer
org-level overrides, rule out specific methods unconditionally, or add risk
scoring, and re-register the subclass under the same `'auth.session.mfa.required'`
name.

Delivery stays consumer-owned: `issueFactorChallenge` returns the recipient and
one-time `code` on its `phone` and `email` branches, and the caller is
responsible for sending it via their SMS/voice provider or transactional email
service. This matches the convention used directly by
`PhoneFactorService.issuePhoneChallenge` and `EmailFactorService.issueEmailChallenge`.

```typescript
import {
  AuthenticationPolicyMappings,
  DefaultMfaRequiredPolicy,
  MfaChallengeService,
  MfaChallengeServiceOptions,
  MfaOrchestrator,
} from '@maroonedsoftware/authentication';

container.bind(MfaChallengeServiceOptions).toConstantValue(new MfaChallengeServiceOptions());
container.bind(MfaChallengeService).toSelf();
container.bind(MfaOrchestrator).toSelf();
// DefaultMfaRequiredPolicy is registered automatically via AuthenticationPolicyMappings.

// Primary factor (e.g. password) has just succeeded:
const issued = await mfaOrchestrator.issueOrChallenge(
  { kind: 'user', actorId: user.id },
  primaryFactor,
  availableFactors, // [{ method, methodId, kind }, …]
);

if (issued.kind === 'allow') {
  // Policy cleared the actor — mint a single-factor session yourself.
  const session = await sessionService.createSession(issued.actor.actorId, { role: user.role }, issued.primaryFactor);
  const token = await sessionService.issueTokenForSession(session.sessionToken);
  return token;
}

// issued.kind === 'challenge' — surface the challenge details to the client.
// issued.challenge.challengeId, issued.challenge.eligibleFactors, issued.challenge.expiresAt
const mfaChallengeId = issued.challenge.challengeId;

// When the client picks a method:
const started = await mfaOrchestrator.issueFactorChallenge(mfaChallengeId, { method: 'phone', methodId: 'phone-1', transport: 'sms' });
if (started.method === 'phone' && !started.alreadyIssued) {
  await twilio.messages.create({ to: started.phoneNumber, from: '+15555550100', body: `Your code: ${started.code}` });
}

// When the client submits the proof:
const completed = await mfaOrchestrator.completeMfa(mfaChallengeId, { method: 'phone', challengeId: 'phone-chal-1', code: '123456' });
// An email proof also accepts an optional `issueMethod` ('code' or 'magiclink'), forwarded to
// `verifyEmailChallenge` so a route serving one flow refuses the other method's challenge.
// completed.actor, completed.primaryFactor, completed.secondaryFactor — mint the final session yourself.
const session = await sessionService.createSession(completed.actor.actorId, { role: user.role }, [
  completed.primaryFactor,
  completed.secondaryFactor,
]);
const token = await sessionService.issueTokenForSession(session.sessionToken);
```

`completeMfa` rejects a proof aimed at a factor the challenge never offered _before_
handing it to a factor service, so an ineligible proof cannot spend the single-use
sub-challenge behind it. Only one completion runs at a time for a given challenge:
a concurrent second call gets a 409, and the lock is released when a proof fails so a
mistyped code does not strand the challenge.

### Step-up policies

Two policies gate sensitive operations on the freshness and shape of factors
on the current session. Both ship as `Default*` implementations registered
under stable names in `AuthenticationPolicyMappings` — subclass to add
risk-scoring or org-level overrides without changing call sites.

The policies are agnostic to the consumer's actor model: callers extract the
session's `factors` array (typically from the resolved actor or session) and
pass it through the policy `context`. Gate on actor kind (e.g. reject
non-human actors with a different `reason`) at the call site or in a
wrapping subclass.

`'auth.session.mfa.satisfied'` — `DefaultMfaSatisfiedPolicy`, also exported as
the constant `MFA_SATISFIED_POLICY`. Gate-style rule
consulted by `@maroonedsoftware/koa`'s `requirePolicy()` (and by anything else
that asks "does this session as-it-stands count as MFA-satisfied?"). Allows
when the session has at least two factors and at least one is not of
`kind: 'knowledge'`. Denies with `WWW-Authenticate: Bearer error="mfa_required"`
attached as a header so SPAs can detect MFA-required responses the same way
they detect 401s.

Note this is a different question from `'auth.session.mfa.required'` (which
the orchestrator consults during a primary→secondary handoff). Subclass to
grant MFA credit to single-factor sessions whose underlying method delegates
MFA elsewhere — e.g. an `oidc` factor from an IdP that enforces 2FA upstream:

```typescript
@Injectable()
class OidcAwareMfaSatisfiedPolicy extends Policy<AuthMfaSatisfiedPolicyContext> {
  async evaluate({ session }: AuthMfaSatisfiedPolicyContext) {
    if (session.factors.some(f => f.method === 'oidc')) return this.allow();
    if (session.factors.length >= 2 && !session.factors.every(f => f.kind === 'knowledge')) {
      return this.allow();
    }
    return this.deny('mfa_required').withHeaders({ 'WWW-Authenticate': 'Bearer error="mfa_required"' });
  }
}

// At bootstrap, replace the default registration:
registry.register(OidcAwareMfaSatisfiedPolicy).useClass(OidcAwareMfaSatisfiedPolicy).asSingleton();
registry.register(PolicyRegistryMap).useFactory(() => {
  const map = new PolicyRegistryMap();
  map.set('auth.session.mfa.satisfied', OidcAwareMfaSatisfiedPolicy);
  return map;
});
```

`'auth.session.recent.factor'` — `DefaultRecentFactorPolicy`. Allows when at least
one factor in `context.factors` matches the supplied constraints
(`anyOfKinds`, `anyOfMethods`, `excludeMethods`) and was re-verified within
`context.within` of `envelope.now`. Denies with
`details.kind === 'step_up_required'`, an embedded `StepUpRequirement`, and
`WWW-Authenticate: Bearer error="step_up_required"` otherwise.

```typescript
const result = await policyService.check('auth.session.recent.factor', {
  factors: session.factors,
  within: Duration.fromObject({ minutes: 5 }),
  anyOfKinds: ['possession', 'biometric'],
  excludeMethods: ['email'],
});
if (!result.allowed) {
  // Return result.details.stepUp to the client so it can drive a re-auth.
}
```

`'auth.session.assurance.level'` — `DefaultAssuranceLevelPolicy`. NIST 800-63B-style
check. `aal1` allows when any one factor is recent enough; `aal2` allows
when the session has knowledge + possession/biometric, or two distinct
non-knowledge factors (passwordless path, distinctness keyed on
`(method, methodId)`). On deny, the embedded `StepUpRequirement.acceptableKinds`
points the client at the kinds that would actually move the session to the
target AAL.

```typescript
const result = await policyService.check('auth.session.assurance.level', {
  factors: session.factors,
  minLevel: 'aal2',
  within: Duration.fromObject({ minutes: 15 }),
});
```

### Account recovery

`RecoveryOrchestrator` coordinates account recovery as a pure state machine
parallel to `MfaOrchestrator`. It covers four scenarios — `password_reset`,
`mfa_recovery`, `unlock`, and `full_recovery` — and dispatches to existing
email / phone factor services for OTP / magic-link delivery plus a new
`RecoveryFactorService` for single-use backup codes.

Like `MfaOrchestrator`, the orchestrator returns structured data; the caller
delivers codes out-of-band and mints application sessions on completion. When an
`AuthenticationSessionService` is bound, `completeRecovery` revokes the actor's
existing sessions after `resetPassword`, `rebindMfaFactor`, and `fullRecovery`.

Started from an `identifier`, a flow answers the same way whether or not an account
is behind it, so it cannot be used to probe for one:

- `initiateRecovery` offers one channel that mirrors the identifier, with a masked
  `label` and a random `methodId`, plus `recoveryCode` for `mfa_recovery` and
  `full_recovery`, less what the policy refuses. The account's other factors are not
  listed. When the identifier cannot recover an account, the challenge is a decoy.
- `issueChannelChallenge` answers a decoy with `decoy: true` and `alreadyIssued: true`.
  Deliver nothing for it, and send the client only `channel`, `challengeId`, and
  `expiresAt`: the other fields say whether the account exists.
- `verifyChannel` refuses every bad proof with the same 400, `{ code: 'not accepted' }`,
  too many attempts included. The factor service's own error is kept as the `cause`.

The time a response takes is not evened out, so deliver codes after responding and
rate-limit these routes.

A phone number is not resolved to an actor by this package. Resolve it yourself and
pass both `identifier` and `actorId`, or the `identifier` alone when nobody has it.
An `actorId` on its own lists every email and phone factor on file, so use that only
for a caller you already know to be the actor.

`verifyChannel` binds the proof to the parent challenge: an email or phone proof
must carry the `channelChallengeId` that `issueChannelChallenge` returned, and the
verified factor must be on the challenge's eligible list. A sub-challenge issued
against another account is rejected with a 400.

**Recovery codes** are stored as their own factor (one row per code, hashed
via the bundled `PasswordHashProvider`). Plaintext is returned exactly once at
generation time. Verification is rate-limited under a per-actor key
(`recovery:{actorId}`) and consumes a code on success.

**Recovery sessions** are issued by `RecoverySessionService` after a channel
is verified. They live under a distinct cache key prefix
(`recovery_session_*`) and have **no JWT issuance path**, so a recovery token
structurally cannot be resolved through `AuthenticationSessionService.getSession`
and cannot authorise application endpoints. A session performs one action, whatever
its reason: the several `grantedActions` of a `full_recovery` session are
alternatives. `completeRecovery` redeems the session before it acts, so two
concurrent calls cannot both act, and puts it back for its remaining time when the
action fails, so a refused password can be corrected and sent again.

Wiring:

```typescript
import {
  RecoveryChallengeService,
  RecoveryChallengeServiceOptions,
  RecoveryFactorService,
  RecoveryFactorServiceOptions,
  RecoveryOrchestrator,
  RecoveryOrchestratorHooksProvider,
  RecoverySessionService,
  RecoverySessionServiceOptions,
} from '@maroonedsoftware/authentication';

container.bind(RecoveryFactorServiceOptions).toConstantValue(new RecoveryFactorServiceOptions());
container.bind(RecoveryFactorService).toSelf();
container.bind(RecoveryChallengeServiceOptions).toConstantValue(new RecoveryChallengeServiceOptions());
container.bind(RecoveryChallengeService).toSelf();
container.bind(RecoverySessionServiceOptions).toConstantValue(new RecoverySessionServiceOptions());
container.bind(RecoverySessionService).toSelf();
container.bind(RecoveryOrchestratorHooksProvider).toConstantValue(
  new RecoveryOrchestratorHooksProvider({
    onUnlock: async actorId => {
      /* clear additional rate limiters */
    },
    onRebindMfaFactor: async ({ actorId, method, methodId }) => {
      /* application-specific rebind; without this hook, completeRecovery answers rebindMfaFactor with a 501 */
    },
    onFullRecovery: async ({ actorId, identityProof }) => {
      /* apply KYC / admin-approved proof */
    },
  }),
);
container.bind(RecoveryOrchestrator).toSelf();
// RecoveryAllowedPolicy is registered automatically via AuthenticationPolicyMappings.
// AuthenticationSessionService is an optional constructor dependency: bind it (as any app
// using sessions already does) and completeRecovery revokes the actor's existing sessions
// after a password reset, an MFA rebind, or a full recovery.
```

Forgot-password flow:

```typescript
// 1. User submits email from a "forgot password" form (unauthenticated).
const { challengeId, eligibleChannels, expiresAt } = await recoveryOrchestrator.initiateRecovery({
  identifier: { kind: 'email', value: input.email },
  reason: 'password_reset',
});
// eligibleChannels holds the address they typed, whether or not it has an account.
// Show a generic "if your account exists, …" message.

// 2. User picks an email channel; deliver the code out-of-band.
const issued = await recoveryOrchestrator.issueChannelChallenge(challengeId, {
  channel: 'email',
  methodId: eligibleChannels[0].methodId!,
});
// `alreadyIssued` is also true for an address with no account, so nothing is sent to it.
// Send the client issued.challengeId and issued.expiresAt, and nothing else from `issued`.
if (issued.channel === 'email' && !issued.alreadyIssued) {
  await sendgrid.send({ to: issued.emailAddress, body: `Your recovery code: ${issued.code}` });
}

// 3. User submits the code. On success, a recovery session is minted.
const verified = await recoveryOrchestrator.verifyChannel(challengeId, {
  channel: 'email',
  channelChallengeId: issued.challengeId,
  code: input.code,
  // Optional: refuse a challenge issued under the other email method.
  issueMethod: 'code',
});
// verified.recoverySessionToken is opaque, single-use, and 10-minute TTL.

// 4. User submits a new password.
await recoveryOrchestrator.completeRecovery(verified.recoverySessionToken, {
  kind: 'resetPassword',
  newPassword: input.newPassword,
});

// `completeRecovery` has already revoked the actor's existing auth sessions (reason
// 'recovery'), because the orchestrator was constructed with an AuthenticationSessionService.
// Without one, do it yourself: await sessionService.revokeAllForSubject(actorId, 'recovery');
```

Recovery codes (issued from authenticated settings UI, redeemed during MFA
recovery or full recovery):

```typescript
// Generate (or regenerate) — show codes to the user exactly once.
const { codes, batchId } = await recoveryFactorService.generateRecoveryCodes(actorId);

// MFA recovery takes a recovery code; the default policy refuses email and phone for it:
await recoveryOrchestrator.issueChannelChallenge(challengeId, { channel: 'recoveryCode' });
await recoveryOrchestrator.verifyChannel(challengeId, { channel: 'recoveryCode', code: input.code });
```

The default `RecoveryAllowedPolicy` allows recovery when at least one eligible
channel exists for the reason. `mfa_recovery` and `full_recovery` additionally have
to be completed with a recovery code: `email` and `phone` are denied with
`mfa_recovery_requires_recovery_code` or `full_recovery_requires_recovery_code`,
and an actor with no codes left with `mfa_recovery_not_authorised` or
`full_recovery_not_authorised`, unless `recoveryAdminApproved: true` is set on the
policy context. In a flow started from an identifier, a refusal that depends on the
account is recorded in the audit trail but answered with a decoy; the caller gets a 403
only when the policy also denies the reason without an `actor`. Otherwise one inbox could reset the password and then replace the
second factor. The policy is asked again, with `channel` set, when a
channel is issued and when it is verified, so a policy that replaces this one
should check `channel` as well (the orchestrator passes the actor through; supply admin approval at
the call site or by subclassing). Subclass and re-register under
`'auth.recovery.allowed'` to layer org-level overrides.

---

### API keys

`ApiKeyService` issues revocable, expiring, scoped machine credentials. Tokens are
`{prefix}_{type}_{body}{checksum}` — 32 random bytes in base62 with a CRC32 over everything before
them — so a truncated or mistyped credential is rejected before any storage read, and secret
scanners can recognise a leaked key.

Only the SHA-256 of the token and its leading characters are stored. A token cannot be recovered
once issued; the remedy for a lost one is `rotate`.

```typescript
import { ApiKeyRepository, ApiKeyService, ApiKeyServiceOptions } from '@maroonedsoftware/authentication';

registry.register(ApiKeyRepository).useClass(MyApiKeyRepository).asSingleton();
registry.register(ApiKeyServiceOptions).useValue(new ApiKeyServiceOptions('acme'));
registry.register(ApiKeyService).useClass(ApiKeyService).asSingleton();
```

```typescript
const service = container.get(ApiKeyService);

// Issue. `token` is the only copy — show it once, never log it.
const { key, token } = await service.create({
  owner: { kind: 'user', actorId: user.id },
  name: 'CI deploy',
  type: 'live',
  scopes: ['deploy'],
  metadata: { repo: 'serverkit' },
  expiresAt: DateTime.utc().plus({ days: 90 }),
});

// Manage.
await service.listForOwner({ kind: 'user', actorId: user.id });
const rotated = await service.rotate(key.id); // old token dead immediately
await service.revoke(key.id);
```

Your `ApiKeyRepository` needs a **unique index on `secretHash`**: it is the lookup key on the
authentication hot path, and a duplicate would mean two keys share a token.

**Revoke keys when an actor loses access.** Nothing in this package knows about your account
lifecycle, so a key outlives a deleted user unless you say otherwise:

```typescript
await service.revokeAllForOwner({ kind: 'user', actorId: user.id }); // returns how many were revoked
```

A key session carries one factor, so `requirePolicy()`'s default MFA gate rejects it. That is
deliberate — a machine credential must not reach an MFA-gated route by accident. Machine routes name
a policy instead:

```typescript
import { API_KEY_SESSION_POLICY, MFA_SATISFIED_OR_API_KEY_POLICY } from '@maroonedsoftware/authentication';

// Machine-only, and the key must carry the `deploy` scope.
router.post('/v1/deploys', requirePolicy({ policy: API_KEY_SESSION_POLICY }), handler);

// Serves a browser and an integration from one path.
router.get('/v1/reports', requirePolicy({ policy: MFA_SATISFIED_OR_API_KEY_POLICY }), handler);
```

Scope enforcement lives in the policy rather than the service, because what a scope permits is a
property of the route and the service has no idea which route a key was presented to.

`SESSION_SCOPE_POLICY` (`auth.session.scope`, context `{ session, scope }`) checks a scope on any
delegated session: an OAuth grant's consented `claims.oauth.scope` or a key's `scopes` (where `*`
matches anything). A person's own session carries neither and passes, since scopes only narrow what
a delegate may do. Pair it with the route's authentication rather than using it alone.

```typescript
import { SESSION_SCOPE_POLICY } from '@maroonedsoftware/authentication';

// A read-only grant or key is refused with insufficient_scope; the person's own session is not.
// `requirePolicy` passes only `{ session }`, so a scope is asserted through the policy service.
const requireScope =
  (scope: string): ServerKitRouterMiddleware =>
  async (ctx, next) => {
    await ctx.container.get(PolicyService).assert(SESSION_SCOPE_POLICY, { session: ctx.authenticationSession, scope });
    await next();
  };

router.post('/v1/roles', requirePolicy(), requireScope('write'), handler);
```

There is no validation cache, so a revocation takes effect on the next request rather than at the
end of a TTL. `lastUsedAt` writes are throttled to one per five minutes per key, so a busy key does
not turn every request into a database write.

---

### Audit logging

Bind one `AuditSink` and every security-relevant operation in the package reports itself: login
success and failure, credential changes, and privilege changes.

```typescript
import { AuditRecorder, AuditSink, type AuthenticationAuditEvent } from '@maroonedsoftware/authentication';

@Injectable()
class DatabaseAuditSink extends AuditSink {
  constructor(
    private readonly rows: AuditRepository,
    private readonly ctx: ServerKitContext,
  ) {
    super();
  }

  async record(event: AuthenticationAuditEvent): Promise<void> {
    await this.rows.insert({
      ...event,
      // The package cannot reach a request, so the sink supplies this.
      context: { correlationId: this.ctx.correlationId, ipAddress: this.ctx.ip },
    });
  }
}

registry.register(AuditSink).useClass(DatabaseAuditSink).asSingleton();
registry.register(AuditRecorder).useClass(AuditRecorder).asSingleton();
```

Every event carries the same envelope: a dotted `type`, a `category`, an `outcome`, an `occurredAt`,
and an `actorId` wherever the package knows one. Switch on `type` with a `default` branch, since a
minor release may add a member.

**Domains and what they cover**

| Domain            | Covers                                                                      |
| ----------------- | --------------------------------------------------------------------------- |
| `session.*`       | Creation, update, rotation, refresh, revocation, replay, validation failure |
| `password.*`      | Verification outcomes, credential changes, lockout cleared                  |
| `email.*`         | Challenge issue, verification, failure, lockout, factor lifecycle           |
| `phone.*`         | The SMS counterpart to `email.*`                                            |
| `authenticator.*` | Registration, enrolment, validation, replay, removal                        |
| `fido.*`          | Registration, enrolment, assertion outcomes, removal                        |
| `oidc.*`          | Authorization outcomes, sign-in, account linking, factor lifecycle          |
| `oauth2.*`        | The non-OIDC counterpart to `oidc.*`                                        |
| `saml.*`          | The SAML counterpart to `oidc.*`, recorded by `@maroonedsoftware/saml`      |
| `mfa.*`           | Gate decisions, per-factor challenges, completion outcomes                  |
| `recovery.*`      | Initiation, channel verification, the credential change, session revocation |
| `api_key.*`       | Issue, authentication, rejection, rotation, revocation                      |

**Events worth alerting on**

Most events are ordinary traffic. These are not:

| Event                                                                | Why it matters                                                        |
| -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `session.refresh_reuse_detected`                                     | A refresh token was presented twice; the family is already revoked    |
| `session.refresh_reuse_within_grace` (a steady stream)               | Reuse answered inside `refreshReuseGrace`; expected occasionally      |
| `password.verify.rate_limited`                                       | The lockout signal. Alert on the rate, not on one occurrence          |
| `email.registration.locked` / `phone.registration.locked`            | Someone is guessing at the code for an address they cannot read       |
| `email.challenge.failed` / `phone.challenge.failed` (`rate_limited`) | A factor is past its hourly limit on wrong codes                      |
| `oauth2.link.rejected` / `oidc.link.rejected`                        | A signed-in user tried to link an identity that is on another account |
| `authenticator.validation.replayed`                                  | A correct code reused. Interception rather than a typo                |
| `recovery.channel.rejected` (`sub_challenge_mismatch`)               | A proof from one account used on another's challenge                  |
| `recovery.initiated` with no `actorId`                               | An identifier that matched nobody. A run of these is enumeration      |
| `recovery.sessions_not_revoked`                                      | A misconfiguration: prior tokens survived a recovery                  |
| `mfa.failed` (`post_verification_mismatch`)                          | A defence-in-depth trip, so a pre-check was bypassed                  |
| `oidc.linked.auto` / `oauth2.linked.auto`                            | An account was joined on a trusted-email match alone                  |
| `fido.verification.failed` (`missing_counter`)                       | Replay protection is off for that credential                          |

**Failure handling.** A sink that throws is caught, logged as `audit.sink_failed`, and the operation
continues, so an audit outage is not a login outage. Alert on that event or the outage is invisible.
Pass `new AuditOptions(true)` for strict mode, where a sink failure aborts the operation instead.

**No secret ever reaches an event.** No password, hash, one-time code, magic-link token, TOTP secret,
provisioning URI, QR code, access token, or refresh token. Events are emitted at the decision point
rather than from a catch block, so `outcome: 'failure'` always means a credential verdict and never
an infrastructure fault.

This replaces `AuthenticationSessionHooks`, which has been removed. `RecoveryOrchestratorHooks` is
**not** affected: it is behavioural rather than observational, since `onRebindMfaFactor` is where
your application mutates the factor and a throw there must abort the recovery.

### OAuth 2.1 authorization server (for MCP clients)

A remote MCP server protected by OAuth needs an authorization server that its clients (claude.ai custom connectors, Claude Code) can discover, register with, and get tokens from. `OAuthAuthorizationServer` is that server's logic. It implements the authorization code grant with PKCE `S256`, refresh tokens with rotation and theft detection, Dynamic Client Registration (RFC 7591), Client ID Metadata Documents, pre-registered clients with an optional secret, resource indicators (RFC 8707), and `iss` on every authorization response (RFC 9207).

**Your app owns the HTTP.** Every method answers a structured result or throws an `OAuthError` carrying its RFC code. The RFC endpoints need RFC 6749 error bodies, which the default error renderer does not produce, so render `error.toBody()` with `error.statusCode` and `error.headers` yourself. You also own the consent page, the session claims you consent with, and revoking a grant.

**A grant is a session.** Exchanging a code mints an ordinary `AuthenticationSessionService` session for the consenting user, carrying their claims and factors plus `claims.oauth` (`{ clientId, clientName?, resource, scope, grantId? }`). Its audience is the resource, so its tokens are refused by every `lookupSessionFromJwt` call that does not ask for that resource. Scopes are advertised and echoed; a route requires one with `SESSION_SCOPE_POLICY` (below). The access token itself carries only the `sessionToken` ([what an access token carries](#what-an-access-token-carries)), so the client cannot read the user's claims from it.

```typescript
import {
  AuthorizationCodeService,
  AuthorizationCodeServiceOptions,
  AuthorizationRequestStore,
  AuthorizationRequestStoreOptions,
  ClientIdMetadataDocumentResolver,
  ClientIdMetadataDocumentResolverOptions,
  DynamicClientRegistrationService,
  IsOAuthError,
  OAuthAuthorizationServer,
  OAuthAuthorizationServerOptions,
  OAuthClientOptions,
  OAuthClientRepository,
  OAuthClientResolver,
  OAuthGrantRepository,
  OAuthTokenEndpoint,
  protectedResourceMetadataUrl,
} from '@maroonedsoftware/authentication';

const origin = 'https://station.example.com';
const resource = `${origin}/api/mcp`;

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
registry.register(OAuthAuthorizationServerOptions).useValue(
  new OAuthAuthorizationServerOptions(
    origin, // issuer
    `${origin}/oauth/authorize`, // your consent page
    `${origin}/api/oauth/token`,
    [resource],
    ['mcp'],
    `${origin}/api/oauth/register`, // omit to turn Dynamic Client Registration off
  ),
);
// Both reach the session service, which is scoped.
registry.register(OAuthTokenEndpoint).useClass(OAuthTokenEndpoint).asScoped();
registry.register(OAuthAuthorizationServer).useClass(OAuthAuthorizationServer).asScoped();
```

The routes, sketched for Koa:

```typescript
const renderOAuthError = (ctx, error) => {
  if (!IsOAuthError(error)) throw error;
  ctx.status = error.statusCode;
  ctx.set(error.headers ?? {});
  ctx.body = error.toBody();
};

router.get('/.well-known/oauth-authorization-server', ctx => {
  ctx.body = ctx.container.get(OAuthAuthorizationServer).metadata();
});
router.get('/.well-known/oauth-protected-resource/api/mcp', ctx => {
  ctx.body = ctx.container.get(OAuthAuthorizationServer).resourceMetadata(resource);
});

router.post('/api/oauth/register', async ctx => {
  try {
    const { response } = await ctx.container.get(OAuthAuthorizationServer).register(ctx.parsedBody);
    ctx.status = 201;
    ctx.body = response;
  } catch (error) {
    renderOAuthError(ctx, error);
  }
});

router.post('/api/oauth/token', async ctx => {
  ctx.set('Cache-Control', 'no-store');
  try {
    ctx.body = await ctx.container.get(OAuthAuthorizationServer).token(ctx.parsedBody, { authorization: ctx.get('authorization') || undefined });
  } catch (error) {
    renderOAuthError(ctx, error);
  }
});

// The consent page's API, behind your normal authentication.
router.get('/api/oauth/authorize/context', requirePolicy(), async ctx => {
  const { subject } = ctx.authenticationSession;
  ctx.body = await ctx.container.get(OAuthAuthorizationServer).describeAuthorizationRequest(ctx.query, subject);
  // 'context' → show consent; 'redirect' → window.location = redirectUrl; 'refuse' → show the error, never redirect
});
router.post('/api/oauth/authorize/approve', requirePolicy(), async ctx => {
  const { subject, claims, factors } = ctx.authenticationSession;
  ctx.body = await ctx.container.get(OAuthAuthorizationServer).approve(ctx.parsedBody.requestId, { subject, claims, factors });
});
router.post('/api/oauth/authorize/deny', requirePolicy(), async ctx => {
  ctx.body = await ctx.container.get(OAuthAuthorizationServer).deny(ctx.parsedBody.requestId, ctx.authenticationSession.subject);
});
```

A consent page that lets the user choose what to grant passes the choice as `consent.scope`: `approve(requestId, { subject, claims, factors, scope: ['mcp', 'read'] })`. RFC 6749 §3.3 lets the server issue a scope other than the one requested on the resource owner's instructions, so it may name any scope in `scopesSupported`, whatever the client asked for; one outside it is a 400 that leaves the request to be answered again. The granted scope replaces the requested one in the grant, the session's `oauth` claim and the token response, and the approval's audit event records both. Omit it to grant the request as asked.

On the MCP route, validate bearer tokens for the resource with `lookupSessionFromJwt(token, false, resource)` and answer a 401 with `WWW-Authenticate: Bearer resource_metadata="${protectedResourceMetadataUrl(resource)}"`. Every other route passes no audience, so it refuses MCP tokens with no extra code.

**Clients.** A `client_id` that is an https URL is a Client ID Metadata Document: the resolver fetches it without following redirects, caps its size, checks that its `client_id` equals the URL exactly, and caches it for its `max-age` (clamped to 60 seconds..24 hours). It refuses IP-literal and `localhost` hosts, and `allowHost` lets you restrict the rest; DNS rebinding is not defended. A failed fetch is remembered for 30 seconds (`failureCacheTtl`), and concurrent requests for one document share a fetch. Dynamic clients expire 90 days after their last use; schedule `OAuthClientRepository.deleteExpired`, since Claude registers a new client per connection. Pre-registered confidential clients store `hashOAuthClientSecret(secret)`; `createOAuthClientSecret()` makes a show-once secret.

**Redirect URIs** match exactly, except that a loopback URI (`http://localhost`, `http://127.0.0.1`, `http://[::1]`) matches on any port, as native apps require. Anything else must be https. The consent context reports the redirect host and whether every registered redirect is loopback, so the page can warn.

**Refresh** rotates the session's refresh token, bound to the client it was issued to and, with a grant repository, to a grant that is not revoked. A refresh token presented by the wrong client is spent by the attempt, so the legitimate client's next refresh trips family revocation. A replayed code or refresh token is always `invalid_grant`.

**Audit.** `oauth.client.registered`, `oauth.authorization.approved`, `oauth.authorization.denied`, `oauth.token.issued`, `oauth.token.refreshed`, and `oauth.token.rejected` (with the RFC error code as `reason`).

---

## API Reference

### `AuthenticationSession`

The resolved session produced by a successful authentication check, and the
authoritative server-side record stored in cache. JWTs issued from this
session are short-lived signed references — revoke the session to invalidate
all tokens derived from it.

| Property         | Type                            | Description                                                                               |
| ---------------- | ------------------------------- | ----------------------------------------------------------------------------------------- |
| `subject`        | `string`                        | Subject identifier (typically a user id)                                                  |
| `sessionToken`   | `string`                        | Opaque random token used as the cache key and embedded in JWTs                            |
| `issuedAt`       | `DateTime`                      | When the session was originally issued                                                    |
| `lastAccessedAt` | `DateTime`                      | When the session was last accessed                                                        |
| `expiresAt`      | `DateTime`                      | When the session expires                                                                  |
| `factors`        | `AuthenticationSessionFactor[]` | MFA factors satisfied in this session                                                     |
| `claims`         | `Record<string, unknown>`       | Arbitrary key/value claims; `accessTokenContent` decides whether access tokens carry them |

### `AuthenticationSessionFactor`

Describes a single satisfied authentication factor within a session.

| Property          | Type                         | Description                                                               |
| ----------------- | ---------------------------- | ------------------------------------------------------------------------- |
| `method`          | `AuthenticationFactorMethod` | Verification method used (e.g. `"password"`, `"authenticator"`, `"fido"`) |
| `methodId`        | `string`                     | Stable identifier for the specific factor record (e.g. a DB row id)       |
| `kind`            | `AuthenticationFactorKind`   | MFA category: `"knowledge"`, `"possession"`, or `"biometric"`             |
| `issuedAt`        | `DateTime`                   | When this factor entry was first added to the session                     |
| `authenticatedAt` | `DateTime`                   | When the factor was most recently re-verified                             |

### `AuthenticationFactorMethod`

```typescript
type AuthenticationFactorMethod = 'phone' | 'password' | 'authenticator' | 'email' | 'fido' | 'oidc';
```

### `AuthenticationFactorKind`

```typescript
type AuthenticationFactorKind = 'knowledge' | 'possession' | 'biometric';
```

| Value        | Meaning            | Examples                        |
| ------------ | ------------------ | ------------------------------- |
| `knowledge`  | Something you know | Password, PIN                   |
| `possession` | Something you have | TOTP app, hardware security key |
| `biometric`  | Something you are  | Fingerprint, face ID            |

### `invalidAuthenticationSession`

A sentinel `AuthenticationSession` value representing an unauthenticated or failed state. All `DateTime` fields are invalid Luxon instances.

```typescript
import { invalidAuthenticationSession } from '@maroonedsoftware/authentication';

if (session === invalidAuthenticationSession) {
  throw httpError(401);
}
```

### `AuthenticationSchemeHandler`

| Method                         | Returns                          | Description                                                                                           |
| ------------------------------ | -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `handle(authorizationHeader?)` | `Promise<AuthenticationSession>` | Parses the `Authorization` header and returns the resolved session, or `invalidAuthenticationSession` |

Returns `invalidAuthenticationSession` when the header is absent, malformed, or no handler is registered for the scheme.

### `AuthenticationHandlerMap`

An injectable `Map<AuthorizationScheme, AuthenticationHandler>`. Register one entry per scheme.

### `AuthenticationHandler`

```typescript
interface AuthenticationHandler {
  authenticate(scheme: string, value: string): Promise<AuthenticationSession>;
}
```

### `AuthorizationScheme`

```typescript
type AuthorizationScheme = 'bearer' | 'basic' | string;
```

### `JwtAuthenticationHandler`

Handles `bearer` tokens by decoding the JWT, extracting the `iss` claim, and delegating to the matching `JwtAuthenticationIssuer`.

### `JwtAuthenticationIssuer`

Abstract base class. Implement `parse(token: string, payload: JwtPayload): Promise<AuthenticationSession>` to validate tokens from a specific issuer. Implementations **must** verify the signature using the raw `token` — the `payload` argument comes from an unverified `jsonwebtoken.decode` call and cannot be trusted on its own. Register instances in `JwtAuthenticationIssuerMap` keyed by the `iss` claim value.

### `BasicAuthenticationHandler`

Handles `basic` tokens by base64-decoding the credential, splitting on `:`, and delegating to `BasicAuthenticationIssuer`.

### `BasicAuthenticationIssuer`

Abstract base class. Implement `verify(username: string, password: string): Promise<AuthenticationSession>`.

### `AuthenticationSessionService`

| Method                                                                                   | Returns                                                  | Description                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createSession(subject, claims, factors, expiration?, device?, audience?)`               | `Promise<AuthenticationSession>`                         | Create and cache a new session; `audience` binds its tokens to one resource                                                                                                                                     |
| `updateSession(token, subject, expiration?, claims?, factor?)`                           | `Promise<AuthenticationSession>`                         | Merge claims/factors; keeps `expiresAt` unless `expiration` is passed, which moves it to `now + expiration`                                                                                                     |
| `createOrUpdateSession(token?, subject, claims, factor, expiration?, device?, options?)` | `Promise<AuthenticationSession>`                         | Create, or update in place, depending on whether the token resolves. `{ rotate: true }` rotates an existing session instead, recording the factor on the new session only                                       |
| `lookupSessionFromJwt(jwt, ignoreExpiration?, expectedAudience?)`                        | `Promise<{ session, jwtPayload }>`                       | Validate an access JWT for the expected audience and retrieve its session                                                                                                                                       |
| `getSession(token)`                                                                      | `Promise<AuthenticationSession \| undefined>`            | Retrieve a session by token                                                                                                                                                                                     |
| `getSessionsForSubject(subject)`                                                         | `Promise<AuthenticationSession[]>`                       | Get all active sessions for a subject                                                                                                                                                                           |
| `revokeAllForSubject(subject, reason?, options?)`                                        | `Promise<number>`                                        | Revoke every active session for a subject, except `options.exceptSessionToken`; returns how many were revoked                                                                                                   |
| `issueTokenForSession(sessionToken, accessTokenExpiresIn?)`                              | `Promise<AuthenticationToken>`                           | Issue an access token AND a single-use refresh token; the lifetime overrides the access token's for this call                                                                                                   |
| `refreshSession(refreshToken, expectedAudience?, guard?)`                                | `Promise<AuthenticationToken>`                           | Rotate the refresh token's `jti`; revokes the family on replay; `guard` can refuse                                                                                                                              |
| `revokeByRefreshToken(refreshToken, expectedAudience?)`                                  | `Promise<{ subject; sessionToken; count } \| undefined>` | End a refresh token's session family for a logout, without spending the `jti`; never throws                                                                                                                     |
| `rotateSession(token, claimOverrides?, expiration?, device?, factor?)`                   | `Promise<{ session, accessToken, refreshToken, ... }>`   | Mint a new session for a privilege change (e.g. MFA step-up or a factor enrolled); keeps the old session's `expiresAt` unless `expiration` is passed, and records `factor` on the new session in the same write |
| `deleteSession(token, reason?)`                                                          | `Promise<void>`                                          | Revoke a session                                                                                                                                                                                                |

`getSessionsForSubject` and `revokeAllForSubject` find a subject's sessions through a per-subject index: a cache set (`auth_subject_sessions_{subject}`) with one member per session token. Every write to it is a single atomic `setAdd` or `setRemove`, so concurrent sign-ins, rotations and sign-outs for one subject cannot drop each other's sessions from it. Its expiry only ever grows, so it outlives the longest-lived session it holds. Entries whose session has already gone are skipped and pruned on read.

Earlier versions kept the index as a JSON array under `auth_session_subject_{subject}`, rewritten on every change, which could lose a session when two writes for one subject overlapped. That key is still read (never written) until it expires, so sessions created before an upgrade stay visible to `revokeAllForSubject`.

`revokeAllForSubject` also covers a request that overlaps it. A rotation in progress answers HTTP 401 instead of returning a new session, and an update in progress does not bring the session back. The second relies on `CacheProvider.update` never creating an entry, so a custom cache provider has to keep to that.

### `AuthenticationSession`

Server-side session record stored in cache. Time fields are Luxon `DateTime` instances in your code; the service serializes them to Unix integers at the cache boundary.

| Field              | Type                              | Description                                                                                  |
| ------------------ | --------------------------------- | -------------------------------------------------------------------------------------------- |
| `sessionToken`     | `string`                          | Opaque session token, also embedded in issued JWTs as `sessionToken`.                        |
| `subject`          | `string`                          | Subject identifier (typically a user id).                                                    |
| `issuedAt`         | `DateTime`                        | When the session was originally created.                                                     |
| `expiresAt`        | `DateTime`                        | When the session expires.                                                                    |
| `lastAccessedAt`   | `DateTime`                        | When the session was most recently accessed.                                                 |
| `factors`          | `AuthenticationSessionFactor[]`   | Factors satisfied during this session.                                                       |
| `claims`           | `Record<string, unknown>`         | Arbitrary claims; `accessTokenContent` decides whether access tokens carry them.             |
| `familyId`         | `string \| undefined`             | Refresh-token family this session belongs to. Carried across `rotateSession`.                |
| `device`           | `SessionDevice \| undefined`      | Where the session began, when the application supplied it.                                   |
| `audience`         | `string \| string[] \| undefined` | The `aud` its tokens carry when not the service default. Carried across `rotateSession`.     |
| `revocationMarker` | `string \| undefined`             | Internal. Lets a rotation notice that it overlapped `revokeAllForSubject`. Never in a token. |

### `AuthenticationSessionFactor`

| Field             | Type                                                                      | Description                                            |
| ----------------- | ------------------------------------------------------------------------- | ------------------------------------------------------ |
| `issuedAt`        | `DateTime`                                                                | When this factor entry was first added to the session. |
| `authenticatedAt` | `DateTime`                                                                | When the factor was most recently re-verified.         |
| `method`          | `'phone' \| 'password' \| 'authenticator' \| 'email' \| 'fido' \| 'oidc'` | The verification method used.                          |
| `methodId`        | `string`                                                                  | Stable identifier for the specific factor record.      |
| `kind`            | `AuthenticationFactorKind`                                                | MFA category.                                          |

### `AuthenticationToken`

OAuth 2.0-style Bearer token response returned by `issueTokenForSession`.

| Field          | Type                | Description                                                                                                                       |
| -------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `accessToken`  | `string`            | The signed JWT to send as a `Bearer` credential.                                                                                  |
| `tokenType`    | `string`            | Always `"Bearer"`.                                                                                                                |
| `expiresIn`    | `number`            | Unix timestamp (seconds) at which the access token expires — taken directly from the JWT's `exp` claim, **not** seconds-from-now. |
| `refreshToken` | `string` (optional) | A refresh token, when issued.                                                                                                     |
| `scope`        | `string`            | Space-separated list of granted scopes.                                                                                           |

### `CacheProvider`

From `@maroonedsoftware/cache`. Implement `get`, `set`, `add`, `update`, `delete`, `setAdd`, `setRemove`, and `setMembers` to plug in any cache backend (Redis, in-memory, etc.). `add`, `setAdd`, and `setRemove` must be atomic: refresh-token rotation and the per-subject session index depend on it.

### `JwtProvider`

Constructed with `(logger, pemPrivateKey, pemPublicKey?)`. When `pemPublicKey` is omitted, the public half is derived from `pemPrivateKey` via `crypto.createPublicKey` — so verification never has to hold the signing key. Pass an explicit `pemPublicKey` (e.g. from JWKS) when sign and verify keys live in different places.

| Method                                                          | Returns                   | Description                                                                                                                                                                                       |
| --------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create(payload, subject, issuer, audience, expiresIn)`         | `{ token, decoded }`      | Sign an RS256 JWT (uses the private key)                                                                                                                                                          |
| `decode(token, issuer, ignoreExpiration?, reThrow?, audience?)` | `JwtPayload \| undefined` | Verify and decode an RS256 JWT (uses the public key). When `audience` is supplied, the token's `aud` claim must match it (string or array of allowed values); omit it to skip the audience check. |

### `OtpProvider`

| Method                                               | Returns               | Description                                            |
| ---------------------------------------------------- | --------------------- | ------------------------------------------------------ |
| `createSecret(numBytes?)`                            | `string`              | Generate a base32-encoded random secret                |
| `generate(secret, options)`                          | `string`              | Generate an HOTP or TOTP value (RFC 4226/6238)         |
| `validate(otp, secret, options, window?)`            | `boolean`             | Validate an HOTP or TOTP value                         |
| `validateWithCounter(otp, secret, options, window?)` | `number \| undefined` | Validate and report which counter or time step matched |
| `generateURI(secret, options, urlOptions)`           | `string`              | Build an `otpauth://` provisioning URI                 |

`options` is an `OtpOptions` object with `type: 'hotp' | 'totp'`, plus `algorithm`, `counter` (HOTP; `window` looks ahead of it, never behind), `periodSeconds` (TOTP), and `tokenLength`. `urlOptions` accepts `issuer` and an optional `label`.

### `OtpProviderMock`

Drop-in replacement for `OtpProvider` for local development and integration tests. `generate` always returns `'000000'`, `validate` always returns `true`, `validateWithCounter` always returns the current step, and each call logs a `WARN` via the injected `Logger`. Never register in production.

### `PasswordStrengthProvider`

Evaluates password strength via zxcvbn-ts with the HaveIBeenPwned matcher enabled. Subclass and register your subclass in the DI container to override the policy.

| Method                                    | Returns                                                                       | Description                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `checkStrength(password, ...userInputs)`  | `Promise<{ valid: boolean, score: 0–4, feedback: { warning, suggestions } }>` | Evaluate strength without throwing. `valid` is `true` when `score >= 3`   |
| `ensureStrength(password, ...userInputs)` | `Promise<void>`                                                               | Throw HTTP 400 with `{ password: warning, suggestions }` when `score < 3` |

`userInputs` are extra strings or numbers (name, email, date of birth, etc.) that zxcvbn penalises if they appear in the password.

### `PkceProvider`

Cache-backed storage for PKCE state (RFC 7636). Wraps an injected `CacheProvider`; entries are namespaced under the `pkce_` key prefix and expire on the cache TTL.

| Method                                                       | Returns                   | Description                                                                  |
| ------------------------------------------------------------ | ------------------------- | ---------------------------------------------------------------------------- |
| `storeChallenge(codeChallenge, value, expiration: Duration)` | `Promise<void>`           | Bind `value` to a code challenge for `expiration`                            |
| `storeVerifier(codeVerifier, value, expiration: Duration)`   | `Promise<void>`           | Same as `storeChallenge`, but derives the challenge from the verifier        |
| `getChallenge(codeChallenge)`                                | `Promise<string \| null>` | Look up the stored value for a challenge; `null` when missing/expired        |
| `getVerifier(codeVerifier)`                                  | `Promise<string \| null>` | Look up the value for the verifier-derived challenge — the standard PKCE op  |
| `takeChallenge(codeChallenge)`                               | `Promise<string \| null>` | Atomically look up and remove the value — the single-use consume             |
| `takeVerifier(codeVerifier)`                                 | `Promise<string \| null>` | Same as `takeChallenge`, but derives the challenge from the verifier         |
| `deleteChallenge(codeChallenge)`                             | `Promise<void>`           | Remove the entry — call after a successful exchange for single-use semantics |
| `deleteVerifier(codeVerifier)`                               | `Promise<void>`           | Same as `deleteChallenge`, but derives the challenge from the verifier       |

### Policies (`auth.factor.email.allowed`, `auth.factor.phone.allowed`)

Email and phone validation are dispatched through `PolicyService` from [`@maroonedsoftware/policies`](../policies/README.md). The bundled `EmailFactorService` and `PhoneFactorService` call `policyService.check('auth.factor.email.allowed', { value })` and `policyService.check('auth.factor.phone.allowed', { value })` respectively, then map the machine-readable `reason` on a denial to a user-facing HTTP 400 (`{ value: <message> }`).

This package ships two `Policy` implementations you can register against those names — or subclass / replace to add stricter rules (regional phone filtering, dynamic deny lists, MX record probing, etc.) without modifying the factor services.

#### `EmailAllowedPolicy`

Rejects malformed email addresses and addresses whose domain is on the configured deny list.

Denial reasons: `'invalid_format'`, `'deny_list'`.

`EmailAllowedPolicyOptions`:

| Option                | Type       | Default | Description                                                                                        |
| --------------------- | ---------- | ------- | -------------------------------------------------------------------------------------------------- |
| `emailDomainDenyList` | `string[]` | `[]`    | Sorted list of email domains to reject (checked via binary search; e.g. disposable mail providers) |

#### `PhoneAllowedPolicy`

Rejects phone numbers that are not in E.164 format. Denial reason: `'invalid_format'`.

#### Wiring

```ts
import { BasePolicyService, type PolicyEnvelope, PolicyRegistryMap, PolicyService } from '@maroonedsoftware/policies';
import { EmailAllowedPolicy, EmailAllowedPolicyOptions, PhoneAllowedPolicy } from '@maroonedsoftware/authentication';

type AuthPolicies = {
  'auth.factor.email.allowed': { value: string };
  'auth.factor.phone.allowed': { value: string };
};

@Injectable()
class AuthPolicyService extends BasePolicyService<AuthPolicies> {
  protected async buildEnvelope(): Promise<PolicyEnvelope> {
    return { now: DateTime.utc() };
  }
}

registry.register(EmailAllowedPolicyOptions).useValue(new EmailAllowedPolicyOptions(['disposable.com', 'tempmail.org']));
registry.register(EmailAllowedPolicy).useClass(EmailAllowedPolicy).asSingleton();
registry.register(PhoneAllowedPolicy).useClass(PhoneAllowedPolicy).asSingleton();
registry.register(PolicyRegistryMap).useFactory(() => {
  const map = new PolicyRegistryMap();
  map.set('auth.factor.email.allowed', EmailAllowedPolicy);
  map.set('auth.factor.phone.allowed', PhoneAllowedPolicy);
  return map;
});
registry.register(PolicyService).useClass(AuthPolicyService).asSingleton();
```

### `PasswordFactorService`

Manages password factors with PBKDF2-SHA512 hashing, password-reuse prevention, and rate-limited verification. Strength checks are delegated to an injected `PasswordStrengthProvider`. Requires that provider, a `RateLimiterCompatibleAbstract` (from `rate-limiter-flexible`), and a `CacheProvider` (used by the staged-registration flow) registered in the DI container.

| Method                                                           | Returns                                                                                            | Description                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createPasswordFactor(actorId, password, needsReset?)`           | `Promise<PasswordFactor>`                                                                          | Validate strength via `PasswordStrengthProvider` and persist a new factor; throws HTTP 409 if one already exists. Returns the new factor                                                                                                                                             |
| `registerPasswordFactor(password, registrationId?)`              | `Promise<{ registrationId, expiresAt: DateTime, issuedAt: DateTime, alreadyRegistered: boolean }>` | Validate strength and stage a hashed registration in the cache for 10 minutes (idempotent — `alreadyRegistered` is `true` on a cache hit)                                                                                                                                            |
| `createPasswordFactorFromRegistration(actorId, registrationId)`  | `Promise<PasswordFactor>`                                                                          | Complete a staged registration; throws HTTP 404 when the registration is missing or expired                                                                                                                                                                                          |
| `hasPendingRegistration(registrationId)`                         | `Promise<boolean>`                                                                                 | Check whether a staged registration is still cached and unexpired                                                                                                                                                                                                                    |
| `updatePasswordFactor(actorId, password, needsReset?, options?)` | `Promise<PasswordFactor>`                                                                          | Replace the password after strength check and reuse check against the last 10 passwords, then revoke the actor's sessions (`options`: `keepSessionToken`, `revokeSessions`). Returns the updated factor                                                                              |
| `verifyPassword(actorId, password)`                              | `Promise<PasswordFactor>`                                                                          | Verify against the stored hash with rate limiting; throws HTTP 401 `invalid_credentials` for a wrong password and a missing or inactive factor alike, HTTP 401 `reset_password` for a right password on a `needsReset` factor, HTTP 429 if rate-limited. Returns the verified factor |
| `changePassword(actorId, password, options?)`                    | `Promise<PasswordFactor>`                                                                          | Set a new password, clear the `needsReset` flag, and revoke the actor's sessions (same `options`). Returns the updated factor                                                                                                                                                        |
| `checkPasswordStrength(password, ...userInputs)`                 | `Promise<{ valid: boolean, score: number, feedback }>`                                             | Pass-through to `PasswordStrengthProvider.checkStrength` for live strength feedback (e.g. a sign-up form meter)                                                                                                                                                                      |
| `ensurePasswordStrength(password, ...userInputs)`                | `Promise<void>`                                                                                    | Pass-through to `PasswordStrengthProvider.ensureStrength`; throws HTTP 400 when the password is below the strength threshold                                                                                                                                                         |
| `clearRateLimit(actorId)`                                        | `Promise<void>`                                                                                    | Reset the verify-password rate-limiter counter for an actor (e.g. after an out-of-band recovery)                                                                                                                                                                                     |
| `deleteFactor(actorId, options?)`                                | `Promise<void>`                                                                                    | Permanently remove the actor's password factor and revoke the actor's sessions (same `options`)                                                                                                                                                                                      |

### `PasswordFactorRepository`

Abstract base class. Extends `FactorRepository<PasswordFactor, PasswordValue>` from the shared factor base contract. Extend and register a concrete implementation so that `PasswordFactorService` can resolve it at runtime.

| Method                                        | Returns                     | Description                                                                                           |
| --------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------- |
| `createFactor(actorId, value: PasswordValue)` | `Promise<PasswordFactor>`   | Persist a new password factor (`value.needsReset` defaults to `false`)                                |
| `updateFactor(actorId, value: PasswordValue)` | `Promise<PasswordFactor>`   | Replace the actor's current password factor value                                                     |
| `getFactor(actorId, factorId)`                | `Promise<PasswordFactor>`   | Retrieve the password factor — pass `actorId` for both args, since password factors are one-per-actor |
| `listFactors(actorId, active?)`               | `Promise<PasswordFactor[]>` | List password factors for an actor (zero or one)                                                      |
| `listPreviousPasswords(actorId, limit)`       | `Promise<PasswordValue[]>`  | Return the most recent `limit` historical password hashes                                             |
| `deleteFactor(actorId, factorId)`             | `Promise<void>`             | Permanently remove the actor's password factor (pass `actorId` for both args)                         |

`PasswordFactor`: `Factor & PasswordValue & { value: PasswordValue; needsReset: boolean }`. `PasswordValue`: `{ hash: string; salt: string; needsReset?: boolean }` — `hash` and `salt` are base64-encoded.

### `EmailFactorService`

| Method                                                             | Returns                                                                                                  | Description                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `registerEmailFactor(value, verificationMethod, registrationId?)`  | `Promise<{ registrationId, code, expiresAt: DateTime, issuedAt: DateTime, alreadyRegistered: boolean }>` | Initiate email factor registration (idempotent — `alreadyRegistered` is `true` on a cache hit)                                                                                                                                                         |
| `createEmailFactorFromRegistration(actorId, registrationId, code)` | `Promise<EmailFactor>`                                                                                   | Complete registration                                                                                                                                                                                                                                  |
| `hasPendingRegistration(registrationId)`                           | `Promise<boolean>`                                                                                       | Check whether a registration is still cached and unexpired                                                                                                                                                                                             |
| `issueEmailChallenge(actorId, factorId, issueMethod)`              | `Promise<{ email, challengeId, code, expiresAt: DateTime, issuedAt: DateTime, alreadyIssued: boolean }>` | Initiate a sign-in challenge (idempotent per method — `alreadyIssued` is `true` on a cache hit for that same `issueMethod`)                                                                                                                            |
| `verifyEmailChallenge(challengeId, code, method?)`                 | `Promise<EmailFactor>`                                                                                   | Complete a sign-in challenge; re-checks the factor is active and returns it (HTTP 401 if it has been deleted or deactivated since the challenge was issued). Pass `method` to refuse a challenge issued under the other verification method with a 404 |
| `hasPendingChallenge(challengeId)`                                 | `Promise<boolean>`                                                                                       | Check whether a challenge is still cached and unexpired                                                                                                                                                                                                |

`EmailFactorServiceOptions`:

| Option                    | Type       | Default    | Description                                                                                                         |
| ------------------------- | ---------- | ---------- | ------------------------------------------------------------------------------------------------------------------- |
| `otpExpiration`           | `Duration` | 10 minutes | How long an OTP-code registration or sign-in challenge stays valid                                                  |
| `magiclinkExpiration`     | `Duration` | 30 minutes | How long a magic link token stays valid                                                                             |
| `tokenLength`             | `number`   | `6`        | Length, in digits, of the generated OTP code (ignored for the `magiclink` method)                                   |
| `maxVerificationAttempts` | `number`   | `5`        | Wrong codes allowed against one challenge or registration before it is destroyed                                    |
| `maxAttemptsPerWindow`    | `number`   | `20`       | Wrong codes allowed for one factor, or one address being registered, across every code requested in `attemptWindow` |
| `attemptWindow`           | `Duration` | 1 hour     | How long a wrong code counts towards `maxAttemptsPerWindow`                                                         |

Email format validation and the disposable-domain deny list are dispatched through `PolicyService` under the [`email.allowed` policy](#policies-emailallowed-phoneallowed) — configure them via `EmailAllowedPolicyOptions`.

### `EmailFactorRepository`

Abstract base class. Extends `FactorRepository<EmailFactor>` from the shared factor base contract and narrows the optional `findFactor` to required, since email-by-address is unique system-wide. Extend and register a concrete implementation so that `EmailFactorService` can resolve it at runtime.

| Method                            | Returns                             | Description                                                                                                                     |
| --------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `createFactor(actorId, value)`    | `Promise<EmailFactor>`              | Persist a new email factor                                                                                                      |
| `findFactor(value)`               | `Promise<EmailFactor \| undefined>` | Find an email factor globally by address — used by registration to detect existing accounts and by sign-in to resolve callbacks |
| `lookupFactor(actorId, value)`    | `Promise<EmailFactor \| undefined>` | Per-actor scoped lookup ("does this actor have this email?")                                                                    |
| `isDomainInviteOnly(domain)`      | `Promise<boolean>`                  | Check whether a domain is invite-only (gates registration)                                                                      |
| `getFactor(actorId, factorId)`    | `Promise<EmailFactor>`              | Retrieve a factor by id, scoped to the owning actor                                                                             |
| `listFactors(actorId, active?)`   | `Promise<EmailFactor[]>`            | List factors for an actor                                                                                                       |
| `deleteFactor(actorId, factorId)` | `Promise<void>`                     | Remove a factor                                                                                                                 |

`EmailFactor`: `Factor & { value: string }` where `value` is the verified email address.

### `AuthenticatorFactorService`

Manages TOTP/HOTP authenticator app factors. Requires an `AuthenticatorFactorServiceOptions` object with at minimum an `issuer` string.

| Method                                                                               | Returns                                                                                                                 | Description                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registerAuthenticatorFactor(actorId, label?, options?, registrationId?, binding?)`  | `Promise<{ registrationId, secret, uri, qrCode, expiresAt: DateTime, issuedAt: DateTime, alreadyRegistered: boolean }>` | Generate a secret, QR code, and cache the pending registration. Resumes the open one (`alreadyRegistered: true`) only for the same `binding`, or for its own `registrationId` when unbound; otherwise supersedes it. `label` is stored on the resulting factor. |
| `createAuthenticatorFactorFromRegistration(actorId, registrationId, code, binding?)` | `Promise<AuthenticatorFactor>`                                                                                          | Verify the first OTP code and persist the factor. A bound setup requires its `binding` (400 otherwise).                                                                                                                                                         |
| `hasPendingRegistration(registrationId)`                                             | `Promise<boolean>`                                                                                                      | Check whether a registration is still cached and unexpired                                                                                                                                                                                                      |
| `validateFactor(actorId, factorId, code)`                                            | `Promise<AuthenticatorFactor>`                                                                                          | Verify a TOTP/HOTP code and return the verified factor; throws HTTP 401 on failure                                                                                                                                                                              |
| `deleteFactor(actorId, factorId)`                                                    | `Promise<void>`                                                                                                         | Remove a factor                                                                                                                                                                                                                                                 |

`AuthenticatorFactorServiceOptions`:

| Option                   | Type         | Default               | Description                                              |
| ------------------------ | ------------ | --------------------- | -------------------------------------------------------- |
| `issuer`                 | `string`     | —                     | Issuer name shown in the authenticator app               |
| `registrationExpiration` | `Duration`   | 30 minutes            | How long a pending registration stays valid              |
| `factorExpiration`       | `Duration`   | 4 hours               | How long a validated factor session remains cached       |
| `defaults`               | `OtpOptions` | TOTP sha1 30s 6-digit | Default OTP options used when none are supplied per-call |

### `AuthenticatorFactorRepository`

Abstract base class. Extends `FactorRepository<AuthenticatorFactor, AuthenticatorFactorOptions, string>` from the shared factor base contract. Extend and register a concrete implementation (e.g. backed by a PostgreSQL table) so that `AuthenticatorFactorService` can resolve it at runtime.

| Method                            | Returns                                     | Description                            |
| --------------------------------- | ------------------------------------------- | -------------------------------------- |
| `createFactor(actorId, options)`  | `Promise<AuthenticatorFactor>`              | Persist a new factor for an actor      |
| `getFactor(actorId, factorId)`    | `Promise<AuthenticatorFactor \| undefined>` | Retrieve a factor by id                |
| `listFactors(actorId, active?)`   | `Promise<AuthenticatorFactor[]>`            | List factors for an actor              |
| `lookupFactor(actorId, label)`    | `Promise<AuthenticatorFactor \| undefined>` | Look up an actor's factor by its label |
| `deleteFactor(actorId, factorId)` | `Promise<void>`                             | Remove a factor                        |

`AuthenticatorFactor`: `Factor & AuthenticatorFactorOptions` — `OtpOptions` with `id`, `actorId`, `active`, `secretHash` (the encrypted OTP secret), and an optional `label?: string`.

### `PhoneFactorService`

Manages phone number factor registration and sign-in challenges. Requires a `PhoneFactorServiceOptions` object.

| Method                                                             | Returns                                                                                                  | Description                                                                                                                                                 |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registerPhoneFactor(value, registrationId?)`                      | `Promise<{ registrationId, code, expiresAt: DateTime, issuedAt: DateTime, alreadyRegistered: boolean }>` | Validate the E.164 number, generate a code, and cache a pending registration (idempotent — `alreadyRegistered` is `true` on a cache hit)                    |
| `createPhoneFactorFromRegistration(actorId, registrationId, code)` | `Promise<PhoneFactor>`                                                                                   | Verify the code, bind the cached phone number to `actorId`, and persist the factor                                                                          |
| `hasPendingRegistration(registrationId)`                           | `Promise<boolean>`                                                                                       | Check whether a registration is still cached and unexpired                                                                                                  |
| `issuePhoneChallenge(actorId, factorId)`                           | `Promise<{ phone, challengeId, code, expiresAt: DateTime, issuedAt: DateTime, alreadyIssued: boolean }>` | Initiate a sign-in challenge for an active factor (idempotent — `alreadyIssued` is `true` on a cache hit)                                                   |
| `verifyPhoneChallenge(challengeId, code)`                          | `Promise<PhoneFactor>`                                                                                   | Complete a sign-in challenge; re-checks the factor is active and returns it (HTTP 401 if it has been deleted or deactivated since the challenge was issued) |
| `hasPendingChallenge(challengeId)`                                 | `Promise<boolean>`                                                                                       | Check whether a challenge is still cached and unexpired                                                                                                     |

`PhoneFactorServiceOptions`:

| Option                    | Type       | Default    | Description                                                                                                        |
| ------------------------- | ---------- | ---------- | ------------------------------------------------------------------------------------------------------------------ |
| `otpExpiration`           | `Duration` | 10 minutes | How long a pending registration or sign-in challenge stays valid                                                   |
| `tokenLength`             | `number`   | `6`        | Length, in digits, of the generated OTP code                                                                       |
| `maxVerificationAttempts` | `number`   | `5`        | Wrong codes allowed against one challenge or registration before it is destroyed                                   |
| `maxAttemptsPerWindow`    | `number`   | `20`       | Wrong codes allowed for one factor, or one number being registered, across every code requested in `attemptWindow` |
| `attemptWindow`           | `Duration` | 1 hour     | How long a wrong code counts towards `maxAttemptsPerWindow`                                                        |

`registerPhoneFactor` rejects invalid phone numbers via the [`phone.allowed` policy](#policies-emailallowed-phoneallowed) on `PolicyService` (HTTP 400 for non-E.164 input). `createPhoneFactorFromRegistration` throws HTTP 404 when the registration has expired and HTTP 400 when the submitted code is invalid. `verifyPhoneChallenge` throws HTTP 404 for an expired/missing challenge, HTTP 401 (`WWW-Authenticate: Bearer error="invalid_factor"`) when the factor has been deactivated since the challenge was issued, and HTTP 400 for an invalid code. The actor is bound at registration completion time, so callers that need to enforce uniqueness against existing factors should do so themselves before calling `createPhoneFactorFromRegistration`.

### `PhoneFactorRepository`

Abstract base class. Extends `FactorRepository<PhoneFactor>` from the shared factor base contract. Extend and register a concrete implementation so that `PhoneFactorService` can resolve it at runtime.

| Method                            | Returns                             | Description                                        |
| --------------------------------- | ----------------------------------- | -------------------------------------------------- |
| `createFactor(actorId, value)`    | `Promise<PhoneFactor>`              | Persist a new factor for an actor                  |
| `lookupFactor(actorId, value)`    | `Promise<PhoneFactor \| undefined>` | Look up a factor by actor and phone number         |
| `getFactor(actorId, factorId)`    | `Promise<PhoneFactor \| undefined>` | Look up a factor by id, scoped to the owning actor |
| `listFactors(actorId, active?)`   | `Promise<PhoneFactor[]>`            | List factors for an actor                          |
| `deleteFactor(actorId, factorId)` | `Promise<void>`                     | Remove a factor                                    |

`PhoneFactor`: `Factor & { value: string }` where `value` is the E.164-formatted phone number.

### `FidoFactorService`

Manages FIDO2/WebAuthn factors. Wraps `fido2-lib` and accepts relying party identifiers per call.

| Method                                                                            | Returns                                                                                                                                                                          | Description                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registerFidoFactor(actorId, options, registrationId?)`                           | `Promise<{ registrationId, attestation: { rp, user, challenge, pubKeyCredParams, timeout, attestation }, expiresAt: DateTime, issuedAt: DateTime, alreadyRegistered: boolean }>` | Generate an attestation challenge and cache the expectations. Resumes the open registration (`alreadyRegistered: true`) only for the same `options.binding`, or for its own `registrationId` when unbound; otherwise supersedes it. Forward `attestation` to `navigator.credentials.create`.        |
| `createFidoFactorFromRegistration(actorId, registrationId, credential, binding?)` | `Promise<FidoFactor>`                                                                                                                                                            | Verify the attestation against the cached registration and persist the factor. A bound registration requires its `binding` (400 otherwise).                                                                                                                                                         |
| `hasPendingRegistration(registrationId)`                                          | `Promise<boolean>`                                                                                                                                                               | Check whether a registration is still cached and unexpired                                                                                                                                                                                                                                          |
| `createFidoAuthorizationChallenge(actorId, factorId, options?)`                   | `Promise<{ challengeId, assertion: { rpId, challenge, rawChallenge, allowCredentials, ... }, expiresAt: DateTime, issuedAt: DateTime, alreadyIssued: boolean }>`                 | Emit an assertion challenge — pass a `factorId` to scope to one factor, or `undefined` to allow any active factor (idempotent). Forward `assertion` to `navigator.credentials.get`. `rawChallenge` is the same value as `challenge` in raw `Buffer` form for callers that prefer bytes over base64. |
| `verifyFidoAuthorizationChallenge(challengeId, credential)`                       | `Promise<FidoFactor>`                                                                                                                                                            | Verify the assertion signature, bump the stored counter, and return the factor                                                                                                                                                                                                                      |
| `hasPendingChallenge(challengeId)`                                                | `Promise<boolean>`                                                                                                                                                               | Check whether a challenge is still cached and unexpired                                                                                                                                                                                                                                             |

`FidoFactorServiceOptions`:

| Option     | Type       | Default              | Description                                                                                            |
| ---------- | ---------- | -------------------- | ------------------------------------------------------------------------------------------------------ |
| `timeout`  | `Duration` | 5 minutes            | How long a pending registration or authorization challenge stays valid (also forwarded to the browser) |
| `rpId`     | `string`   | `'localhost'`        | Default relying party id when not overridden per call                                                  |
| `rpName`   | `string`   | `'Localhost'`        | Default human-readable relying party name when not overridden per call                                 |
| `rpOrigin` | `string`   | `'http://localhost'` | Default relying party origin when not overridden per call                                              |
| `rpIcon`   | `string?`  | —                    | Default icon URL when not overridden per call                                                          |

`RegisterFidoFactorOptions`: `{ label?, rpId?, rpName?, rpOrigin?, rpIcon?, userName, userDisplayName }`. The `rp*` fields all fall back to the corresponding `FidoFactorServiceOptions` defaults; `label` is stored on the resulting `FidoFactor`.

`AuthorizeFidoFactorOptions`: `{ rpId?, rpOrigin? }`. Both fields fall back to the corresponding `FidoFactorServiceOptions` defaults; the `options` argument to `createFidoAuthorizationChallenge` may also be omitted entirely.

`createFidoFactorFromRegistration` throws HTTP 404 with `{ registrationId: 'not found' }` when the registration has expired or does not exist, HTTP 400 with `{ actorId: 'invalid actor' }` or `{ binding: 'invalid binding' }` when the actor or binding does not match the registration, and HTTP 401 with `error="invalid_credentials"` on attestation failure. `createFidoAuthorizationChallenge` throws HTTP 404 with `{ factorId: 'not found' }` when a supplied `factorId` is unknown, or with `{ actorId: 'no factors found' }` when no `factorId` is supplied and the actor has no active factors. `verifyFidoAuthorizationChallenge` throws HTTP 404 with `{ challengeId: 'not found' }` when the challenge is missing/expired, HTTP 401 with `error="invalid_credentials"` on signature failure, and HTTP 401 with `error="invalid_factor"` when the credential is unknown, the matching factor is deactivated, or the credential does not belong to the factor that was scoped at issue time.

### `FidoFactorRepository`

Abstract base class. Extends `FactorRepository<FidoFactor, FidoFactorOptions, string>` from the shared factor base contract. Extend and register a concrete implementation so that `FidoFactorService` can resolve it at runtime.

| Method                                            | Returns                            | Description                                                                                                                |
| ------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `createFactor(actorId, options)`                  | `Promise<FidoFactor>`              | Persist a new factor (`options: FidoFactorOptions` carries `publicKey`, `publicKeyId`, `counter`, and an optional `label`) |
| `listFactors(actorId, active?)`                   | `Promise<FidoFactor[]>`            | List the actor's factors, used to populate `allowCredentials`                                                              |
| `getFactor(actorId, factorId)`                    | `Promise<FidoFactor \| undefined>` | Retrieve a factor by row id                                                                                                |
| `lookupFactor(actorId, credentialId)`             | `Promise<FidoFactor \| undefined>` | Look up a factor by credential id (the `id` field of `PublicKeyCredential`)                                                |
| `updateFactorCounter(actorId, factorId, counter)` | `Promise<void>`                    | Persist the latest signature counter; must be strictly increasing (regression = cloned authenticator)                      |
| `deleteFactor(actorId, factorId)`                 | `Promise<void>`                    | Remove a factor                                                                                                            |

`FidoFactor`: `Factor & FidoFactorOptions`.

`FidoFactor`: `{ id: string; actorId: string; active: boolean; publicKey: string; publicKeyId: string; counter: number; label?: string }`.

### `OidcProviderRegistry`

Resolves providers from an injected `OidcProviderSource` on every lookup, and lazily resolves an `openid-client` `Configuration` per provider. The discovery cache is fingerprinted by issuer, client id, client secret, and `allowInsecureIssuer`: a changed fingerprint rediscovers, and a provider the source no longer lists loses its cached entry.

| Method                   | Returns                                | Description                                                                              |
| ------------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------- |
| `getConfig(name)`        | `Promise<OidcProviderConfig>`          | Look up the provider as the source lists it now; throws HTTP 404 for unknown providers   |
| `isPublicClient(name)`   | `Promise<boolean>`                     | `true` when the provider has no `clientSecret`                                           |
| `getConfiguration(name)` | `Promise<openid-client.Configuration>` | Lazy-resolve and cache the discovery-backed Configuration; deduplicates concurrent calls |
| `listProviders()`        | `Promise<string[]>`                    | Names of every provider the source lists now                                             |

### `OidcProviderSource`

Abstract class and DI token. Implement `list(): Promise<readonly OidcProviderConfig[]> | readonly OidcProviderConfig[]` to supply providers at runtime. It is called on every registry lookup, so cache anything expensive inside it. `OidcProviderRegistryConfig` is the static implementation: `new OidcProviderRegistryConfig(providers)`.

`OidcProviderConfig`: `{ name; issuer: URL; clientId; clientSecret?; scopes: string[]; redirectUri: URL; authorizeParams?: Record<string, string>; persistRefreshToken?: boolean; allowInsecureIssuer?: boolean; trustEmail?: (profile: OidcProfile) => boolean | Promise<boolean> }`. `trustEmail` replaces the `email_verified === true` rule for auto-linking and email conflicts on that provider. Omit `clientSecret` for public (mobile/SPA) clients — the registry uses `openid-client.None()` and PKCE becomes mandatory.

### `OidcFactorService`

| Method                                                                                 | Returns                                                                   | Description                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `beginAuthorization({ provider, intent, actorId?, redirectAfter?, authorizeParams? })` | `Promise<{ url: URL; state; expiresAt: DateTime }>`                       | Build the IdP authorize URL and cache the round-trip state record (state, nonce, PKCE verifier, `max_age`). `authorizeParams` (`login_hint`, `max_age`, `prompt`, `acr_values`) merge over the provider's                |
| `completeAuthorization({ params })`                                                    | `Promise<OidcAuthorizationResult>`                                        | Exchange the auth code, validate the id_token (and `auth_time` when `max_age` was asked), fetch userinfo, and resolve to a factor; 409 when a link's identity is taken, 403 when a step-up's identity is not the actor's |
| `createFactorFromAuthorization(actorId, authorizationId)`                              | `Promise<OidcFactor>`                                                     | Complete the `new-user` branch by attaching the cached profile to a freshly created actor                                                                                                                                |
| `refreshAccessToken(actorId, factorId)`                                                | `Promise<{ accessToken; expiresAt: DateTime \| null; scope?; idToken? }>` | Rotate the access token using the persisted refresh token; re-encrypts a rotated refresh token automatically                                                                                                             |
| `hasPendingAuthorization(authorizationId)`                                             | `Promise<boolean>`                                                        | Check whether a `new-user` pending authorization is still cached and unconsumed                                                                                                                                          |
| `stashAuthenticatedExchange({ actorId, factorId, isNewUser? })`                        | `Promise<string>`                                                         | Stash a completed authorization under a one-time `exchangeId` so a follow-up route (e.g. an MFA gate) can pick the flow back up                                                                                          |
| `redeemAuthenticatedExchange(exchangeId)`                                              | `Promise<OidcAuthenticatedExchange \| null>`                              | Single-use redeem of a stash from `stashAuthenticatedExchange`. Returns `null` if expired or already consumed                                                                                                            |

`OidcAuthorizationResult` is a discriminated union with `kind` ∈ `'signed-in' | 'linked' | 'new-user' | 'stepped-up'`. The first three carry `intent: 'sign-in' | 'link'`; `'stepped-up'` carries `intent: 'step-up'` with `actorId`, `factorId`, and `profile`, and is the only result a `step-up` flow returns. `OidcAuthorizationIntent` is `'sign-in' | 'link' | 'step-up'` and `OidcAuthorizeParams` is `{ login_hint?; max_age?: number; prompt?; acr_values? }`. `OidcProfile` adds `amr?: string[]`, `acr?: string`, and `authTime?: DateTime`. The `'new-user'` branch carries `authorizationId` and an optional `emailConflict: { actorId; reason: 'unverified-email' }` when the IdP-claimed email matches an existing actor but is unverified.

`OidcAuthenticatedExchange`: `{ actorId; factorId; isNewUser? }`. Carries the bare facts needed to mint a session after the gate clears — `isNewUser` is true when the actor was created during this exchange (typically forwarded from a `new-user` completion).

`OidcFactorServiceOptions`:

| Option                            | Type       | Default    | Description                                                                                                                                                                                       |
| --------------------------------- | ---------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stateExpiration`                 | `Duration` | 10 minutes | How long a state record (the round-trip between authorize and callback) lives                                                                                                                     |
| `pendingAuthorizationExpiration`  | `Duration` | 30 minutes | How long a `new-user` pending authorization survives before the caller must complete it                                                                                                           |
| `authenticatedExchangeExpiration` | `Duration` | 2 minutes  | How long a `stashAuthenticatedExchange` entry lives before the caller must redeem it                                                                                                              |
| `maxRedirectAfterLength`          | `number`   | 2048       | Longest `redirectAfter` `beginAuthorization` accepts, in characters; a longer one is a 400 `{ redirectAfter }`. It is cached with every state record, anonymous starts included, so it is bounded |

### `OidcActorEmailLookup`

Abstract bridge from a verified email to an actor id. Used by the auto-link flow. Return `undefined` for ambiguity to force the caller through the explicit new-user / link path.

| Method                    | Returns                        | Description                                                       |
| ------------------------- | ------------------------------ | ----------------------------------------------------------------- |
| `findActorByEmail(email)` | `Promise<string \| undefined>` | Resolve an email to an actor id; `undefined` when no match exists |

### `OidcFactorRepository`

Abstract base class. Implementations should enforce uniqueness on `(provider, subject)`.

Extends `FactorRepository<OidcFactor, OidcFactorValue, OidcFactorLookup>` from the shared factor base contract and narrows the optional `findFactor` to required, since `(provider, subject)` is unique system-wide.

| Method                                                                                                      | Returns                            | Description                                                                        |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------- |
| `createFactor(actorId, value: OidcFactorValue)`                                                             | `Promise<OidcFactor>`              | Persist a new factor                                                               |
| `findFactor({ provider, subject })`                                                                         | `Promise<OidcFactor \| undefined>` | Find a factor globally by its provider-side identity (sign-in callback resolution) |
| `lookupFactor(actorId, { provider, subject })`                                                              | `Promise<OidcFactor \| undefined>` | Per-actor scoped lookup ("does this actor have this provider+subject linked?")     |
| `lookupFactorsByEmail(email)`                                                                               | `Promise<OidcFactor[]>`            | Look up by last-seen email — used by the auto-link flow                            |
| `getFactor(actorId, factorId)`                                                                              | `Promise<OidcFactor>`              | Retrieve a factor by id, scoped to the owning actor                                |
| `listFactors(actorId, active?)`                                                                             | `Promise<OidcFactor[]>`            | List factors for an actor (account-settings UI)                                    |
| `updateRefreshToken(factorId, { encryptedRefreshToken, encryptedRefreshTokenDek, refreshTokenExpiresAt? })` | `Promise<void>`                    | Update the persisted refresh token after rotation                                  |
| `updateEmail(factorId, email)`                                                                              | `Promise<void>`                    | Update the last-seen email                                                         |
| `updatePicture(factorId, picture)`                                                                          | `Promise<void>`                    | Update the last-seen avatar URL (requires a `picture` column)                      |
| `deleteFactor(actorId, factorId)`                                                                           | `Promise<void>`                    | Remove a factor                                                                    |

`OidcFactor`: `Factor & OidcFactorValue` — `{ id; actorId; active; provider; subject; email?; picture?; encryptedRefreshToken?; encryptedRefreshTokenDek?; refreshTokenExpiresAt?: DateTime }`.

`OidcFactorValue`: `{ provider; subject; email?; picture?; encryptedRefreshToken?; encryptedRefreshTokenDek?; refreshTokenExpiresAt?: DateTime }` — payload accepted by `createFactor`.

`OidcFactorLookup`: `{ provider; subject }` — argument accepted by `lookupFactor`.

### `OAuth2ProviderRegistry`

Holds OAuth-2.0-only provider adapters. No discovery step — adapters are constructed at app boot and looked up by name.

| Method            | Returns                | Description                                      |
| ----------------- | ---------------------- | ------------------------------------------------ |
| `getConfig(name)` | `OAuth2ProviderConfig` | Look up the config; throws HTTP 404 when unknown |
| `listProviders()` | `string[]`             | Names of all registered providers                |

`OAuth2ProviderConfig`: `{ name; client: OAuth2ProviderClient; scopes: string[]; usesPKCE: boolean; fetchProfile: (accessToken) => Promise<Omit<OAuth2Profile, 'provider'>>; persistRefreshToken?: boolean }`.

`OAuth2ProviderClient`: adapter interface — `createAuthorizationURL(state, codeVerifier | null, scopes)`, `validateAuthorizationCode(code, codeVerifier | null)`, optional `refreshAccessToken(refreshToken)`. Wrap a provider-specific client (typically an [`arctic`](https://www.npmjs.com/package/arctic) provider).

### `OAuth2FactorService`

Mirrors `OidcFactorService`'s public surface. Same method names, same result shape (`OAuth2AuthorizationResult` with `'signed-in' | 'linked' | 'new-user'`), same `emailConflict` discriminant. See the [Usage section](#oauth-20-factors-non-oidc) for example wiring.

| Method                                                               | Returns                                                             | Description                                                                                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `beginAuthorization({ provider, intent, actorId?, redirectAfter? })` | `Promise<{ url: URL; state; expiresAt: DateTime }>`                 | Build the provider authorize URL and cache the round-trip state record                                                |
| `completeAuthorization({ callbackUrl })`                             | `Promise<OAuth2AuthorizationResult>`                                | Exchange the auth code, fetch the provider profile, and resolve to a factor                                           |
| `createFactorFromAuthorization(actorId, authorizationId)`            | `Promise<OAuth2Factor>`                                             | Complete the `new-user` branch                                                                                        |
| `refreshAccessToken(actorId, factorId)`                              | `Promise<{ accessToken; expiresAt?: DateTime; scopes?; idToken? }>` | Rotate the access token via the adapter's `refreshAccessToken`; throws HTTP 400 when the adapter doesn't implement it |
| `hasPendingAuthorization(authorizationId)`                           | `Promise<boolean>`                                                  | Check whether a pending authorization is still cached                                                                 |

`OAuth2FactorServiceOptions`: `stateExpiration` (10 min), `pendingAuthorizationExpiration` (30 min) and `maxRedirectAfterLength` (2048 characters) by default, as on `OidcFactorServiceOptions`. A longer `redirectAfter` is refused by `beginAuthorization` with a 400 `{ redirectAfter }` before anything is cached.

### `OAuth2ActorEmailLookup`

Same contract as `OidcActorEmailLookup` — separate type so the two factor services can be wired up independently.

### `OAuth2FactorRepository`

Abstract base class with the same surface as `OidcFactorRepository`. Extends `FactorRepository<OAuth2Factor, OAuth2FactorValue, OAuth2FactorLookup>` and narrows `findFactor` to required for the same reason. Stored in a separate table from OIDC factors — the trust model differs (userinfo vs signed id_token) and `(provider, subject)` uniqueness lives in a different namespace.

`OAuth2Factor`: `Factor & OAuth2FactorValue` — same shape as `OidcFactor`.

`OAuth2FactorValue` / `OAuth2FactorLookup`: same shape as the OIDC equivalents.

### `OAuthAuthorizationServer`

| Method                                         | Returns                                  | Description                                                                                                                                              |
| ---------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `metadata()`                                   | `AuthorizationServerMetadata`            | RFC 8414 document. `registration_endpoint` only when registration is on                                                                                  |
| `resourceMetadata(resource)`                   | `ProtectedResourceMetadata \| undefined` | RFC 9728 document for a served resource                                                                                                                  |
| `describeAuthorizationRequest(query, subject)` | `Promise<AuthorizationContextResult>`    | Validate and stash for consent; `context`, `redirect` (with `iss`), or `refuse` (never redirect)                                                         |
| `approve(requestId, consent)`                  | `Promise<{ redirectUrl }>`               | Issue a code for the stashed request, granting `consent.scope` when given; 400 for an unsupported scope, 404 when unknown, decided, or another subject's |
| `deny(requestId, subject)`                     | `Promise<{ redirectUrl }>`               | Redirect with `access_denied`                                                                                                                            |
| `register(body)`                               | `Promise<{ client, response }>`          | Dynamic Client Registration; 404 when off                                                                                                                |
| `token(body, headers?)`                        | `Promise<TokenResponse>`                 | `authorization_code` and `refresh_token` grants; every refusal is an `OAuthError`                                                                        |

`OAuthAuthorizationServerOptions`: `(issuer, authorizationEndpoint, tokenEndpoint, resources, scopesSupported, registrationEndpoint?, sessionExpiration?)`.

### `OAuthTokenEndpoint`

`exchange(body, headers?)` behind `OAuthAuthorizationServer.token`. A code exchange authenticates the client, redeems the code, upserts the grant (when a grant repository is bound), and mints a session whose audience is the resource and whose `claims.oauth` is an `OAuthSessionClaim`. A refresh passes the served resources as the expected audience and a guard requiring the same client and a live grant. Any 4xx from the session service becomes `invalid_grant`.

### `OAuthClientResolver`

| Method                      | Returns                | Description                                                                                                 |
| --------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------- |
| `resolve(clientId)`         | `Promise<OAuthClient>` | Metadata document for an https id (when bound), else the repository; `invalid_client` if unknown or expired |
| `authenticate(credentials)` | `Promise<OAuthClient>` | `none`, `client_secret_post`, or `client_secret_basic`; 401 `invalid_client` on failure                     |
| `recordUse(client, at?)`    | `Promise<void>`        | Touch the client; extends a dynamic client's expiry                                                         |

### `OAuthClientRepository` / `OAuthGrantRepository`

Abstract classes you implement. Clients: `findByClientId`, `create`, `touchLastUsed(clientId, at, extendTo?)`, `deleteExpired(before)`. Grants (optional): `upsert({ clientId, subject, resource, scope })` (one per client, subject, and resource; clears `revokedAt`), `find(id)`, `recordUse(id, at)`.

### `AuthorizationCodeService` / `AuthorizationRequestStore`

`issue(request, consent)` answers a 60-second code; `redeem(code, { clientId, redirectUri, codeVerifier, resource? })` answers it once and throws `invalid_grant` on any mismatch. `stash(request, subject)` holds a validated request for 10 minutes; `take(id, subject)` answers it once, to that subject only.

### OAuth helpers

| Export                                                                    | Description                                                            |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `OAuthError` / `IsOAuthError`                                             | `HttpError` with `code`, `description`, and `toBody()` (RFC 6749 §5.2) |
| `parseAuthorizationRequest(query, client, policy)`                        | `valid`, `redirect`, or `refuse`                                       |
| `redirectUriMatches`, `validateRegisteredRedirectUri`, `describeRedirect` | Redirect URI rules                                                     |
| `verifyPkceS256`, `isPkceS256Challenge`                                   | PKCE `S256`                                                            |
| `buildAuthorizationRedirect(redirectUri, params)`                         | Adds `code` or `error`, `state`, and `iss`                             |
| `buildAuthorizationServerMetadata`, `buildProtectedResourceMetadata`      | The two metadata documents                                             |
| `authorizationServerMetadataUrl`, `protectedResourceMetadataUrl`          | Their well-known URLs                                                  |
| `getOAuthSessionClaim(session)`                                           | `claims.oauth`, or `undefined` for a session not minted for a client   |
| `createOAuthClientSecret`, `hashOAuthClientSecret`                        | Show-once secret and its stored digest                                 |

## License

MIT — see [LICENSE](./LICENSE).
