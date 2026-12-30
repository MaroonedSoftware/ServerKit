---
'@maroonedsoftware/scim': major
---

Security: SCIM routes can no longer be mounted without authentication by accident.

**Breaking:** `routeGuards` is required by `createScimRouter` and `scimRoutes`, and has to hold at least one guard. Leaving it out used to mount user and group creation, update, and deletion open to anyone. Both now throw a `ServerkitError` when the routes are built. Pass `routeGuards: 'none'` to mount them open, when something in front of the server authenticates them.

**Breaking, Fastify only:** `routeGuards` run as `onRequest` hooks instead of `preHandler`, so a refused request's body is never read. A guard of your own that reads `request.body` finds it unset. `requireScimScope` needs no change.
