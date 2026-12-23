---
'@maroonedsoftware/authentication': minor
---

Security: fixes to one-time codes, account recovery, session revocation, and federated sign-in.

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
