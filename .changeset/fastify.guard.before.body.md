---
'@maroonedsoftware/fastify': minor
---

Security: `requirePolicy` is meant for a route's `onRequest`, so a caller it refuses is answered before the body is read.

It is now typed `onRequestAsyncHookHandler`, and the documentation and examples put it there. A route that has it in `preHandler` or `preValidation` works as before, and logs a warning at startup when the route accepts a body. Move the guard to fix it: `{ onRequest: [requirePolicy()] }`. `requireSignature` needs the body and stays in `preHandler`.
