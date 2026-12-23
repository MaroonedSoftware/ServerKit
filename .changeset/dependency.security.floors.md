---
'@maroonedsoftware/mcp': patch
'@maroonedsoftware/zod': patch
'@maroonedsoftware/permissions': patch
'@maroonedsoftware/permissions-dsl': patch
---

Raise the minimum versions of dependencies with published security advisories: `@modelcontextprotocol/sdk` to 1.32.0 and `zod` to 4.6.6.

`koa` and `fastify` are peer dependencies, so your app chooses their versions. Upgrade to `koa` 3.3.1 and `fastify` 5.12.5 or later to get their fixes.
