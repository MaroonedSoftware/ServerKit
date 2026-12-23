---
'@maroonedsoftware/servercore': minor
---

Security: `DefaultSignaturePolicy`, the rule behind `requireSignature` on Koa and Fastify, denies with `missing_secret` when the configured `secret` is blank. It used to accept requests signed with an empty key.
