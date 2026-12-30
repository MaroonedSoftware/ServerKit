---
'@maroonedsoftware/mcp': patch
'@maroonedsoftware/scim': patch
---

Remove optional peers, and one dependency, the package never imported:

- `mcp`: the optional `@maroonedsoftware/cache` peer. You can still back the SDK's `eventStore` with it; declare it in your app.
- `scim`: the optional `koa` peer, which `@maroonedsoftware/koa` already requires, and the `@maroonedsoftware/utilities` dependency.
