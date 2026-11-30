---
'@maroonedsoftware/authentication': minor
---

An access token can now live for less than its session. `AuthenticationSessionServiceOptions` takes an optional sixth argument, `accessTokenExpiresIn`, used only where the access JWT is minted, so a 1-hour access token can sit on a 30-day session and 30-day refresh token and be renewed through `refreshSession`. Unset, access tokens keep living for `expiresIn` as before.

`issueTokenForSession` takes an optional per-call access-token lifetime, for a holder that is handed only the access token and never refreshes, such as a time-boxed pass. A later `refreshSession` goes back to the configured lifetime.
