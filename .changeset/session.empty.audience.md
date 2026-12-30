---
'@maroonedsoftware/authentication': minor
---

Security: an empty audience list no longer turns the audience check off. `lookupSessionFromJwt`, `refreshSession`, and `revokeByRefreshToken` refuse every token when `expectedAudience` is `[]`.

**Default change:** `new AuthenticationSessionServiceOptions(issuer, audience, …)` throws when `audience` is `[]`, `''`, or a list with a blank entry, so the misconfiguration shows at startup.
