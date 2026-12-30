---
'@maroonedsoftware/koa': minor
---

Rate limiting and `ctx.ip` can be made to work behind a proxy.

- `new ServerKitServerBuilder({ proxy, proxyIpHeader, maxIpsCount })` tells Koa to read the client address from the proxy's header. Off by default, as before. With `proxy: true`, `maxIpsCount` defaults to 1, so the address is the one your proxy added and not one the caller sent. Set it to the number of proxies in front of the app.
- `rateLimiterMiddleware(limiter, { key })` counts by something other than `ctx.ip`, and `serverKitDefaultMiddleware(container, { rateLimiter: { key } })` passes it through.
