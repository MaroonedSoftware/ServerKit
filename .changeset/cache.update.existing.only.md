---
'@maroonedsoftware/cache': patch
---

Security: `IoRedisCacheProvider.update` with a `ttl` no longer recreates an entry that was deleted or expired. It already behaved this way without a `ttl`. A session revoked while it was being updated could come back.
