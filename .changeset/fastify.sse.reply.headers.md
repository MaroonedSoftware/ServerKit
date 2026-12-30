---
'@maroonedsoftware/fastify': patch
---

An SSE stream keeps the headers already set on the reply. `openSseReply` and `serverFeedRoutes` dropped them, so a stream opened from another origin arrived without the headers `corsPlugin` had set and the browser refused it. The stream's own headers still win.
