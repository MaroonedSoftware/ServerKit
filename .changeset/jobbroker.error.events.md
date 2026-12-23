---
'@maroonedsoftware/jobbroker': minor
---

`PgBossJobRunner.start()` now logs the `error` events pg-boss emits. Nothing listened for them before, so a dropped database connection could end the process. A process that starts pg-boss without a runner still needs its own `pgboss.on('error', …)`.

A dead-letter queue that is itself registered now gets its own policy even when a queue that references it is registered first. It was created plain, and its `retryLimit`, `expiresIn` and other settings were silently ignored. Existing queues are updated on the next start.
