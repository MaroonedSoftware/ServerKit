# @maroonedsoftware/jobbroker

## 1.16.0

### Minor Changes

- 49530ad: `PgBossJobRunner.start()` now logs the `error` events pg-boss emits. Nothing listened for them before, so a dropped database connection could end the process. A process that starts pg-boss without a runner still needs its own `pgboss.on('error', …)`.

  A dead-letter queue that is itself registered now gets its own policy even when a queue that references it is registered first. It was created plain, and its `retryLimit`, `expiresIn` and other settings were silently ignored. Existing queues are updated on the next start.

## 1.15.1

### Patch Changes

- bd9ea20: Recommend `groupConcurrency` for keeping a group's jobs from overlapping across nodes. With pg-boss 12.38.1 and later it holds under simultaneous fetches, so the docs no longer call it approximate. `localGroupConcurrency` is described as the in-process limit for a queue one node consumes.
- 917234d: Require pg-boss 12.38.2. Before 12.38.1, workers that fetched at the same moment could each claim a job of one group and run the group past its `groupConcurrency`. 12.38.2 also stops maintenance from deleting a job that is waiting for its retry.

## 1.15.0

### Minor Changes

- 0fb8eb7: Add `JobWorkerPolicy.localGroupConcurrency`, mapped to pg-boss's `localGroupConcurrency`: an exact per-group limit counted by the node's own workers, so a group's jobs never overlap on that node. It is now the documented way to keep one key's jobs in order. `groupConcurrency` is counted in the database and spans nodes, but two workers fetching at once can both start a job from the same group, so the docs now describe it as a load bound rather than an ordering guarantee. A queue whose merged worker policy sets both now fails at `runner.start()` with an error naming the queue, before anything is created or started.

## 1.14.0

### Minor Changes

- eb0c470: Add job groups. `JobSendOptions.group` (`{ id, tier? }`) puts a job in a group, and `JobWorkerPolicy.groupConcurrency` limits how many jobs of one group run at once across every node, so one key's jobs run one at a time while other keys run in parallel. The pg-boss backend passes them through as pg-boss's `group` job option and `groupConcurrency` work option, and `groupConcurrency` merges through `defaultWorkerPolicy` like the other worker fields.

## 1.13.0

### Minor Changes

- 9e13320: Keep many schedules on one queue, each with its own key, time zone and recurrence.

  - `JobBroker.schedule(name, recurrence, payload?, options?)` accepts an RFC 5545 recurrence rule (for example `FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9;BYMINUTE=0`) as well as a cron expression, and takes a new `JobScheduleOptions` of `{ key?, timeZone?, missed?: 'skip' | 'once' }`. A job name holds one schedule per key, and scheduling again with the same key replaces it.
  - `JobBroker.unschedule(name, key?)` removes the schedule with that key. Without a key it removes only the unkeyed schedule, as before.
  - New `JobBroker.getSchedules(name, key?)` returns `JobSchedule { name, key, recurrence, timeZone, payload? }[]`.
  - New `JobBroker.previewSchedule(recurrence, { timeZone?, from?, count? })` returns the next occurrences as Luxon `DateTime`s without storing anything.
  - `PgBossJobBroker.unschedule` now runs on the `PgBossConnectionProvider` executor, so an unschedule inside a transaction rolls back with it.
  - The optional `pg-boss` peer now requires `^12.38.0`.

  Calls without the new arguments behave as they did. Custom `JobBroker` subclasses must implement `getSchedules` and `previewSchedule` (throwing `NotSupportedError` is allowed).

## 1.12.3

### Patch Changes

- 81615ac: Correct the published AGENTS.md guides against the source: fix snippets that did not compile, remove exports that do not exist, add missing ones, and bring the dependency lines in line with each package.json. No runtime change.
- Updated dependencies [81615ac]
  - @maroonedsoftware/errors@1.9.2
  - @maroonedsoftware/logger@1.1.10

## 1.12.2

### Patch Changes

- Updated dependencies [97a75be]
  - @maroonedsoftware/errors@1.9.1

## 1.12.1

### Patch Changes

- 7587006: Update runtime dependency ranges across the workspace (injectkit ^1.7.1, zod ^4.5.4, deepmerge-ts ^8, raw-body ^4, qs ^6.16, kysely ^0.29.5, pg ^8.23, @modelcontextprotocol/sdk ^1.30, @fastify/busboy ^3.2.2, and related minors).
- Updated dependencies [7587006]
  - @maroonedsoftware/logger@1.1.9

## 1.12.0

### Minor Changes

- 6152d6d: Add `JobWorkerPolicy` and `PermanentJobError`, and settle each job in a batch on its own.

  `PgBossJobRunner.start()` registered every worker with `pgboss.work(name, handler)` — the two-argument
  overload — and exposed no property that would feed a third. pg-boss defaults `localConcurrency` and
  `batchSize` to 1, so every ServerKit queue ran a single worker fetching one job at a time and there was
  no supported way to change that short of subclassing the runner.

  Declare a `worker` policy on the registration, or set `defaultWorkerPolicy` on the runner for a
  baseline every queue inherits. The two merge field-by-field, the same way `defaultQueuePolicy` and a
  registration's `policy` already do:

  ```typescript
  registry.set('image.thumbnail', { job: ThumbnailJob, worker: { concurrency: 8 } });
  ```

  `concurrency` is the knob for a queue that is falling behind — each unit is an independent worker
  settling its own job. `batchSize` makes one worker fetch several jobs at once, trading round trips for
  latency on any single job.

  Workers now run with pg-boss's `perJobResults`, so the runner reports each job's outcome instead of
  throwing. Previously one rejection failed the entire batch, and every job in it was retried — including
  the ones that had already succeeded. A poison message now fails, retries, and dead-letters alone, with
  its own error as its own output. When more than one job in a batch fails, the batch-wide view is kept
  as a logged `ServerkitError` whose cause is an `AggregateError` of every failure.

  Per-job settlement also makes a new disposition reachable. A job that throws `PermanentJobError`
  declares its failure permanent: it skips its remaining retries and dead-letters on the first attempt,
  instead of spending a full retry budget on input that can never succeed.

  ```typescript
  throw new PermanentJobError('Malformed webhook payload').withDetails({ issues });
  ```

  The match is a direct `instanceof`, so wrapping a transient error in one makes it permanent, while a
  transient error that merely carries one as its cause stays retryable. Anything else a handler throws is
  still treated as transient and retried exactly as before.

  The `pg-boss` peer floor moves from `^12.5.4` to `^12.21.0`: `localConcurrency` arrived in 12.6.0 and
  `perJobResults` in 12.21.0. An older peer would ignore `perJobResults`, take the handler's result array
  as the batch's single output, and mark every job complete — including the failed ones.

### Patch Changes

- Updated dependencies [e2e968d]
  - @maroonedsoftware/errors@1.9.0

## 1.11.5

### Patch Changes

- be035ce: Ship the MIT LICENSE file in the published package tarball, and link to it from the README.
- Updated dependencies [be035ce]
  - @maroonedsoftware/errors@1.8.5
  - @maroonedsoftware/logger@1.1.8

## 1.11.4

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.4
  - @maroonedsoftware/logger@1.1.7

## 1.11.3

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.3
  - @maroonedsoftware/logger@1.1.6

## 1.11.2

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.2
  - @maroonedsoftware/logger@1.1.5

## 1.11.1

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.1
  - @maroonedsoftware/logger@1.1.4

## 1.11.0

### Minor Changes

- 528f24e: `PgBossJobRunner` now runs each job execution in its own scoped container instead of resolving jobs from the root container.

  Previously every job was resolved directly off the injected root container. Because InjectKit caches a `scoped` registration in whichever container first resolves it, and child scopes inherit a parent's cache, a scoped dependency reached through a job became a process-lifetime singleton shared by every job execution, and was then inherited by every scope created from the root afterwards, including the per-request scopes from `serverKitContextMiddleware`. An `AppConfigSection` injected into a job, for example, froze its `.value` snapshot at the first job run and leaked that stale snapshot into subsequent requests.

  Each item in a batch now resolves from a scope created via `container.createScopedContainer()`, disposed once that item settles. This makes `asScoped()` registrations behave per job execution (the job-side equivalent of a request scope) and releases container-owned disposables that previously accumulated on the root for the lifetime of the process. A disposal failure is logged rather than rethrown, so it cannot mask the job's own outcome or trigger a spurious retry.

  This changes behavior for anything that was relying on the accidental sharing: a `scoped` dependency that was effectively a singleton across jobs is now constructed per execution. Registrations that should genuinely be shared process-wide should be `asSingleton()`.

  Adds a `JobContext` injection token, registered in each execution's scope, so a job or any of its collaborators can inject the job currently running (`id`, `name`, the cancellation `signal`, and `expiresIn` when the backend reports one) instead of threading that metadata through by hand. Call the new `registerJobContext(registry)` before `build()` whenever a registered service injects it: `Registry.build()` validates the dependency graph up front, and the runner's per-execution override only exists at runtime. Resolving `JobContext` outside a job execution throws rather than returning a stale context.

  A failure to resolve the job from the container is now logged like any other job failure, and its scope is disposed. Previously it rejected the batch item unlogged.

## 1.10.0

### Minor Changes

- 9df92a6: Add `KyselyTransactionConnectionProvider` to `@maroonedsoftware/jobbroker/pgboss`.

  Register it as a request-scoped override of `PgBossConnectionProvider` and every enqueue performed during the request inserts on the active Kysely transaction's connection, so the job row and the surrounding domain writes commit or roll back together. It strips Kysely plugins before adapting the transaction, since pg-boss runs raw SQL through `executeQuery` and a column-rewriting plugin would corrupt pg-boss's own result columns.

  The constructor accepts `KyselyLike`, a structural type satisfied by both `Kysely<DB>` and `Transaction<DB>` with no type argument or cast, so the package still has no dependency on `kysely`.

## 1.9.0

### Minor Changes

- 52009e2: Add configurable per-queue retry and dead-letter policy, plus dead-letter monitoring, to the pg-boss backend.

  - **Retry & dead-letter policy.** A new `JobQueuePolicy` (retry limit, retry delay, exponential backoff, backoff cap, expiry, and a dead-letter queue name — durations as Luxon `Duration`s) can be declared on a `PgBossJobRegistration` where the job is mapped. `PgBossJobRunner` threads the policy into pg-boss `createQueue`/`updateQueue`: absent queues are created with the options, existing queues are reconciled, and a referenced dead-letter queue is auto-created if it does not exist. A runner-level `defaultQueuePolicy` applies shared defaults beneath each queue's own policy.
  - **Dead-letter monitoring.** A new `JobMonitor` abstraction (with `PgBossJobMonitor`) lets a consumer observe and remediate queues: `getQueueStats` (depth/health for alerting), `listJobs` (inspect poison messages), `redrive` (move dead-lettered jobs back to their source, rate-limited), `deleteJob` (discard), and `retryJob` (re-attempt in place). It operates on raw queue names without a registry check, so unregistered dead-letter sinks are serviceable.

  Fully backward-compatible: queues with no policy are created exactly as before, `PgBossJobRegistration.cron` is now optional so a policy can be attached to on-demand jobs, and the monitor is additive.

## 1.8.2

### Patch Changes

- dfe5304: Security and robustness hardening across the workspace.

  - **appconfig**: reject `__proto__`/`constructor`/`prototype` key segments in `nestKeys` (prototype-pollution guard), isolate config-change listener errors so one throwing listener can't abort a reload, replace arrays on deep-merge (last-wins) instead of concatenating, and make secret/env resolver prefixes non-greedy and always global.
  - **authentication**: atomically claim the refresh-token `jti` (via the new `CacheProvider.add`) to close a refresh-reuse race, pin JWT verification to `RS256`, bound failed OTP/code attempts on the authenticator/email/phone factors (new `maxValidationAttempts`/`maxVerificationAttempts` options, HTTP 429 when exceeded), and split Basic credentials on the first colon only.
  - **cache**: add `CacheProvider.add` (atomic set-if-absent claim primitive) and make `update` apply `XX` so an expired key is not resurrected without a TTL.
  - **discord/slack/telegram/whatsapp**: add a per-request `requestTimeoutMs` (default 10s), redact secret tokens from REST-client logs, and neutralize `@everyone`/`@here`/broadcast mentions in outgoing text. Discord additionally acks multi-reply interactions out of band.
  - **koa**: reject `origin: '*'` combined with `credentials: true`, honor an inbound `X-Request-Id`, bound the binary parser body (new `BinaryParserOptions`, 20MB default, HTTP 413), and resolve wildcard media-type registrations (e.g. `application/*+json`).
  - **multipart**: bound field/parts counts by default (`MAX_FIELDS`/`MAX_PARTS`) so a field flood cannot exhaust memory.
  - **errors**: map Postgres foreign-key violations (23503) to HTTP 409 Conflict instead of 404.
  - **scim**: enforce `userName` required and unique on user PATCH (400/409).
  - **permissions-dsl**: reject reserved namespace names (JS keywords, permission builders, the `model` export) that would otherwise generate uncompilable output.
  - **utilities**: accept UUID versions 6/7/8 in `isUuid`.
  - **storage**: write files atomically (temp file + rename) so a mid-write crash can't leave a truncated file readable as complete.
  - **jobbroker**: reject the pg-boss work handler when a job in the batch fails so retry/dead-letter policies actually apply.
  - **johnny5**: strip dotenv inline comments on unquoted values without corrupting quoted ones.
  - **zod**: fall back to a stable message for issue codes that carry none.

- Updated dependencies [dfe5304]
- Updated dependencies [dfe5304]
  - @maroonedsoftware/logger@1.1.3
  - @maroonedsoftware/errors@1.8.0

## 1.8.1

### Patch Changes

- Updated dependencies [b00d9b4]
  - @maroonedsoftware/errors@1.7.1

## 1.8.0

### Minor Changes

- d5be1c1: Add deferred job enqueueing to `JobBroker.send` via an optional `JobSendOptions` argument. Pass `startAfter` as a Luxon `Duration` (relative delay) or `DateTime` (absolute earliest-run time) to defer a job instead of running it immediately. The pg-boss backend maps this onto its native `startAfter` (a `Duration` becomes relative seconds, a `DateTime` becomes an absolute `Date`); the option is expressed as intent so future backends (SQS `DelaySeconds`, Cloud Tasks `scheduleTime`) can map it too and throw `NotSupportedError` for delays they cannot honor.

### Patch Changes

- b759188: Bump shared runtime dependencies: `injectkit` to `^1.6.0` across packages, plus package-specific bumps to `zxcvbn-ts` (authentication), `@slack/web-api` (slack), `mime-types` (storage), and `prettier` (permissions-dsl).
- Updated dependencies [b759188]
  - @maroonedsoftware/logger@1.1.2

## 1.7.0

### Minor Changes

- 62e6fe1: Add job cancellation and management to `JobBroker`. `send` now returns the new job id, and the broker gains `cancel`, `resume`, `deleteJob`, and `getJob`. `cancel` stops a job whether it is still queued or already running: running jobs are cancelled cooperatively via an `AbortSignal` now passed to `Job.run(payload, signal)`, and the `PgBossJobRunner` polls for cancellation (configurable via `cancelPollIntervalSeconds`) so cancellation works across processes. Adds a normalized `JobInfo`/`JobState` and a `NotSupportedError` so alternative backends can declare unsupported operations. Backward compatible — existing handlers that ignore the signal and callers that ignore the returned id keep working.

## 1.6.0

### Minor Changes

- 4ed2f1f: Move the pg-boss backend behind a subpath export so importing the core no longer statically loads `pg-boss`. `pg-boss` is now an optional peer dependency, and the core entry (`Job`, `JobBroker`, `JobRunner`) pulls in no backend.

  Breaking: import the pg-boss classes (`PgBossJobBroker`, `PgBossJobRunner`, `PgBossJobRegistryMap`, `PgBossConnectionProvider`) from `@maroonedsoftware/jobbroker/pgboss` instead of the package root.

## 1.5.0

### Minor Changes

- a9bdcba: Support transactional job enqueue via a `PgBossConnectionProvider`. `PgBossJobBroker` now sources the pg-boss `db` executor for each `send`/`schedule` from an injected `PgBossConnectionProvider`, so overriding it in a request scope (e.g. with pg-boss's `fromKysely(trx)`) enqueues jobs atomically with the surrounding transaction. The default provider preserves existing pooled behavior. BREAKING: `PgBossJobBroker` now requires a `PgBossConnectionProvider` constructor argument — register `PgBossConnectionProvider` in your DI container.

## 1.4.3

### Patch Changes

- a167ee3: Bump runtime dependencies (notably `injectkit` to 1.4.1) and relax the pgboss job registration type guard so it accepts the updated `Identifier` shape.
- Updated dependencies [a167ee3]
  - @maroonedsoftware/logger@1.1.1

## 1.4.2

### Patch Changes

- 108c1d4: Cross-package security and correctness audit.
  - **authentication**: `JwtAuthenticationIssuer.parse` now receives both the raw `token` and the decoded `payload` (was just `payload`) — implementations **must** verify the signature against trusted key material because the payload is unverified. `JwtProvider` accepts an optional `pemPublicKey` and now verifies tokens with the public key (derived from the private PEM when not supplied) so verification paths never have to hold the signing key. `updateSession` resets `expiresAt` to `now + expiration` (absolute) instead of stacking it on top of the existing expiry — a chatty client can no longer extend a session past its configured lifetime. FIDO assertion verification rejects factors that are missing their replay counter instead of silently degrading to "no counter check". Magic-link redirect HTML now embeds the URL via `JSON.stringify` so the assignment string cannot be escaped. Authorization-header parsing splits on the first space only, preserving multi-token credentials such as `Digest username="…", nonce="…"`.
  - **encryption**: `EncryptionProvider.createKey` is now `async` and derives keys with **Argon2id** (the OWASP-recommended memory-hard KDF, shared with `Argon2idPasswordHashProvider` via the new `ARGON2ID_DEFAULTS` export) instead of PBKDF2-HMAC-SHA512 at 65 535 iterations. Callers must `await` and any keys previously derived from a passphrase will no longer match — re-derive and re-encrypt. The per-id lock chain inside `InMemoryKmsProvider` was rewritten with `async`/`await`, fixing a `prev.then(fn, fn)` bug that broke serialisation when a queued operation rejected. Removed an unreachable `KeyRetiredError` guard on the encrypt path. `kms/in-memory.kms.provider.ts` renamed to `kms/in.memory.kms.provider.ts` to match the project's dot-separated filename convention — deep imports must update the path.
  - **errors**: The `@OnError` decorator now **rethrows** the original error after invoking the handler. Handlers that map errors continue to work (they throw their replacement, which short-circuits the rethrow); handlers that only logged and swallowed will start propagating errors. `isPostgresError` is stricter — it requires `code` to be a string in the 5-character SQLSTATE shape, so generic Node errors (`ENOENT`, axios errors with a `code`, etc.) are no longer mis-routed through the Postgres mapper.
  - **appconfig**: `AppConfigProviderGcpSecrets.getSecret` now throws a `ServerkitError` (with the original error attached as `cause` and `secretId` / `projectId` in `internalDetails`) when Secret Manager rejects, instead of silently substituting `''` and booting the service with empty passwords / API keys. `canParse` resets the regex's `lastIndex` before testing, fixing a stateful-`/g`-flag bug that returned `false` for matching strings on subsequent calls. `AppConfigBuilder.build()` now returns an empty config when no sources are registered instead of crashing on `deepmerge()` of zero arguments. Added a workspace dependency on `@maroonedsoftware/errors`.
  - **jobbroker**: `PgBossJobRunner` now `await`s `pgboss.work(...)` and wraps the per-batch job execution in `Promise.allSettled`, so pg-boss no longer marks a batch complete before the jobs have actually finished. Each job in a batch now resolves its own `Job` instance from the DI container, matching the documented "resolved for each execution" contract.
  - **koa**: `requireSignature` middleware compares HMAC digests with `crypto.timingSafeEqual` (with a length guard for missing/short signatures) instead of `!==`, removing a timing-attack vector on webhook signatures.
  - **scim**: `ScimUserService` and `ScimGroupService` use Luxon `DateTime.utc().toISO()` for `meta.created` / `meta.lastModified` instead of native `Date#toISOString()`, matching the project-wide Luxon convention.

## 1.4.1

### Patch Changes

- 9e2c2de: chore: update package versions for dependencies and devDependencies
  - @maroonedsoftware/logger@1.1.0

## 1.4.0

### Minor Changes

- d7c5735: Call and await this.pgboss.start() at the beginning of PgBossJobRunner.start() to ensure the pgboss instance is running before calling getQueue/createQueue.

## 1.3.0

### Minor Changes

- 922f585: upgrading to typescript 6

### Patch Changes

- Updated dependencies [922f585]
  - @maroonedsoftware/logger@1.1.0

## 1.2.0

### Minor Changes

- 5ded700: updating tests

## 1.1.0

### Minor Changes

- dc9e6d1: update packages
- 337289b: adding authentication package and middleware, this is mostly stubs to prep for future work

### Patch Changes

- @maroonedsoftware/logger@1.0.0

## 1.0.0

### Major Changes

- 2d69860: Initial release

### Patch Changes

- Updated dependencies [2d69860]
  - @maroonedsoftware/logger@1.0.0
