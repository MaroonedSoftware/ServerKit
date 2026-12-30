---
'@maroonedsoftware/serverfeed': minor
'@maroonedsoftware/koa': minor
'@maroonedsoftware/fastify': minor
---

Security: the server feed says who may open it, and carries less by default.

**Breaking:** `serverFeedRouter` (`@maroonedsoftware/koa/serverfeed`) and `serverFeedRoutes` (`@maroonedsoftware/fastify/serverfeed`) need a `policy`, and throw without one. The default used to be the MFA policy, which any user with two factors passes, while the feed shows the whole server's activity. Name a policy only operators pass. `policy: MFA_SATISFIED_POLICY` keeps the old behaviour, and `false` still admits any valid session.

**Default change:** `ServerFeed.reportError` no longer puts the stack in `data.stack`; construct the feed with `includeStacks: true` to keep it. `ServerFeedLogger` mirrors only the message, not the parameters logged with it; pass `{ forwardParams: true }` as its fourth argument to keep them.
