---
'@maroonedsoftware/authentication': patch
'@maroonedsoftware/fastify': patch
'@maroonedsoftware/koa': patch
'@maroonedsoftware/permissions': patch
---

Remove dependencies the package never imported, so installs are smaller:

- `authentication`: `arctic` and `zxcvbn-ts`. The password check uses the `@zxcvbn-ts/*` packages, which stay.
- `fastify`: `@maroonedsoftware/appconfig`.
- `koa`: `@maroonedsoftware/appconfig` and `luxon`.
- `permissions`: `injectkit`.

If your app imports one of these without declaring it, add it to your own dependencies. The likeliest case is `arctic`, which the OAuth 2.0 sign-in example uses.
