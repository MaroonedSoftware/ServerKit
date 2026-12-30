---
'@maroonedsoftware/servercore': minor
'@maroonedsoftware/koa': minor
'@maroonedsoftware/fastify': minor
---

A server whose boot fails or is interrupted no longer keeps serving, and its `start` hooks no longer overlap its `shutdown` hooks.

**Default change:** when a module's `start` hook throws, `builder.start()` still rejects with the error, and the server now closes: it stops listening, runs the `shutdown` hooks, and exits with code 1. It used to stay listening, half wired. Pass `closeOnStartFailure: false` to `start` to keep that and close it yourself. Catch the rejection either way, because an unhandled one ends the process before the `shutdown` hooks have run.

A shutdown that begins while `start` hooks are running skips the ones not yet started, and waits up to `shutdownGraceMs` for the one in flight before it runs any `shutdown` hook. `builder.start()` then resolves, and an error from the interrupted hook is logged instead of thrown.

`ServerKitCrashKind` gains `'startFailed'`, so an exhaustive `switch` over it needs the new case.
