---
'@maroonedsoftware/mcp': minor
---

Bound what one MCP caller can cost the server, and check where requests come from.

- A tool name longer than 128 characters is no longer compared with every registered tool. A 900 KB name blocked the process for about 5 seconds.
- `McpConfig.maxSessions` caps stateful sessions, at 1,000 by default. At the limit a new session replaces the longest-idle one of the subject holding the most, or is answered 503 when those are all in use. Raise it if you expect more clients connected at once.
- `McpConfig.allowedHosts` and `allowedOrigins` answer any other `Host` or `Origin` with 403. An endpoint running with `allowUnauthenticated` now answers only to loopback by default, against DNS rebinding: list its name in `allowedHosts` to reach it another way. Stateless routes must pass the new `getHeader` option to `dispatch` for these checks to run.
- `dispatchStateful` answers 400 to a POST with no parsed body, which the SDK would otherwise read with no size limit.
