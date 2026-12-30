---
'@maroonedsoftware/authentication': minor
---

Security: changing or removing a password signs the actor out everywhere. Sessions opened with the old password used to stay valid.

**Default change:** `PasswordFactorService.updatePasswordFactor`, `changePassword`, and `deleteFactor` revoke all of the actor's sessions, including the one making the request, when an `AuthenticationSessionService` is bound in the container. They take a last `options` argument:

- `keepSessionToken` keeps one session signed in. Pass the current session's token on a "change my password" route.
- `revokeSessions: false` restores the old behaviour.

Also new: `revokeAllForSubject` takes `{ exceptSessionToken }`, the `'credential_change'` revocation reason, and the audit events `password.sessions_revoked` and `password.sessions_not_revoked` (no session service bound). An exhaustive `switch` over `SessionRevocationReason` or the audit event types needs the new cases.
