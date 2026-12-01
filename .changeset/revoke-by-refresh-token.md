---
'@maroonedsoftware/authentication': minor
---

`AuthenticationSessionService.revokeByRefreshToken(refreshToken, expectedAudience?)` ends a session from its refresh token, for a logout whose access token has already expired. It verifies the token like `refreshSession` but never claims or rotates its `jti`, revokes the token's session and every session rotated from it with reason `'logout'`, and marks the family revoked so the reuse grace cannot hand its tokens back. Only sessions of the token's own subject are touched. It never throws for a token it cannot act on: an expired, malformed, wrong-audience or already-revoked token returns `undefined` and changes nothing.
