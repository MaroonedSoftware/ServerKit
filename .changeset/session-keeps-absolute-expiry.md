---
'@maroonedsoftware/authentication': minor
---

A step-up no longer extends a session. `rotateSession` and `updateSession` (and so `createOrUpdateSession` on a live session) keep the session's absolute `expiresAt` when no `expiration` is passed, where they used to reset it to now plus `expiresIn`, so re-verifying a factor 29 days into a 30-day session leaves one day, not thirty. The cache TTL is the time that is left, and a session already past its expiry is refused with a 401. Passing `expiration` still moves the expiry to now plus that lifetime, for a caller that wants a sliding session.
