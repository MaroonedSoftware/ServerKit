---
'@maroonedsoftware/authentication': minor
---

Security: a refresh token no longer outlives its session. Its `exp` is the sooner of `refreshExpiresIn` and the session's `expiresAt`, and no token is issued for a session past its expiry (401).

**Default change:** a client that reads the refresh token's `exp` sees an earlier one when the session is shorter than `refreshExpiresIn`. After extending a session with `updateSession(token, subject, expiration)`, issue new tokens: the refresh token already issued keeps the earlier expiry.

The documented setup is corrected too: `expiresIn` is how long a sign-in lasts, and `accessTokenExpiresIn` is what keeps access tokens short.
