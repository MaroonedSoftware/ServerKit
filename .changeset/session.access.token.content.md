---
'@maroonedsoftware/authentication': major
---

Security: an access token held by another party no longer carries the session's data. An access token is signed, not encrypted, so its holder can read whatever it carries.

**Breaking:** the access token of a session with its own `audience`, or of an OAuth grant (`claims.oauth`), carries only its `sessionToken` besides the registered claims. It used to carry the session's `factors` and all of its `claims`. A resource server or client that reads `claims` or `factors` from the token must look the session up instead: `lookupSessionFromJwt` returns it in full.

Tokens of ordinary sessions are unchanged. The new `accessTokenContent` option, the last argument of `AuthenticationSessionServiceOptions`, sets the content for every session: `'session'` restores the old behaviour, `'reference'` carries only the `sessionToken`, and a list such as `['plan']` carries those claims and no factors.
