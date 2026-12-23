# @maroonedsoftware/jobbroker

A flexible background job processing library with support for scheduled and on-demand jobs. Currently ships with a [pg-boss](https://github.com/timgit/pg-boss) implementation for PostgreSQL-backed job queues.

## Features

- **Abstract interfaces** for easy testing and alternative implementations
- **Dependency injection** support via [injectkit](https://www.npmjs.com/package/injectkit)
- **Scheduled jobs** on cron expressions or RFC 5545 recurrence rules, many per queue with their own key and time zone
- **On-demand jobs** for immediate execution
- **Cancellation** of queued _and_ running jobs, plus state lookup, delete, and resume
- **Per-queue retry & dead-letter policy** for retry limits, backoff, and poison-message capture
- **Per-queue worker policy** for concurrency, batch size, poll interval, and per-group limits (across every node, or in process on one)
- **Job groups** on send, so jobs sharing a key run one at a time while other keys run in parallel
- **Per-job settlement** so one failing job in a batch never drags its siblings into retry
- **Permanent failures** that skip remaining retries and dead-letter immediately
- **Dead-letter monitoring** to inspect, redrive, retry, or discard failed jobs
- **PostgreSQL backing** for reliability and transactional guarantees

## Installation

```bash
pnpm add @maroonedsoftware/jobbroker injectkit pg-boss reflect-metadata
```

> **Note:** InjectKit requires `reflect-metadata` to be imported at your application entry point and TypeScript configured with `experimentalDecorators: true` and `emitDecoratorMetadata: true`.

`pg-boss` is an optional peer dependency. The pg-boss backend lives behind a subpath export so importing the core (`@maroonedsoftware/jobbroker`) never loads it:

| Import                               | Contents                                                                                                                                            | Pulls in      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `@maroonedsoftware/jobbroker`        | `Job`, `JobContext`, `registerJobContext`, `JobBroker`, `JobRunner`, `JobMonitor`, `JobInfo`, `JobState`, `JobQueuePolicy`, `NotSupportedError`     | nothing extra |
| `@maroonedsoftware/jobbroker/pgboss` | `PgBossJobBroker`, `PgBossJobRunner`, `PgBossJobMonitor`, `PgBossJobRegistryMap`, `PgBossConnectionProvider`, `KyselyTransactionConnectionProvider` | `pg-boss`     |

## Quick Start

### 1. Define a Job

Create a job by extending the `Job` base class:

```typescript
import { Injectable } from 'injectkit';
import { Job } from '@maroonedsoftware/jobbroker';

interface EmailPayload {
  to: string;
  subject: string;
  body: string;
}

@Injectable()
export class SendEmailJob extends Job<EmailPayload> {
  constructor(private readonly emailService: EmailService) {
    super();
  }

  async run(payload: EmailPayload, signal?: AbortSignal): Promise<void> {
    // Forward `signal` to async work so the job stops promptly when cancelled.
    await this.emailService.send(payload.to, payload.subject, payload.body, { signal });
  }
}
```

> The optional `signal` is aborted when the job is cancelled or the runner shuts down. Honoring it is how a long-running job becomes cancellable — see [Cancelling jobs](#cancelling-jobs).

### 2. Register Jobs

Create a registry and register your jobs:

```typescript
import { PgBossJobRegistryMap } from '@maroonedsoftware/jobbroker/pgboss';

const registry = new PgBossJobRegistryMap();

// On-demand job (triggered manually)
registry.set('send-email', SendEmailJob);

// Scheduled job (runs on a cron schedule)
registry.set('daily-report', {
  job: DailyReportJob,
  cron: '0 9 * * *', // Every day at 9 AM
});

// On-demand job with a retry / dead-letter policy (see "Retry & dead-letter policy")
registry.set('deliver-webhook', {
  job: DeliverWebhookJob,
  policy: {
    retryLimit: 5,
    retryDelay: Duration.fromObject({ seconds: 30 }),
    retryBackoff: true,
    deadLetter: 'deliver-webhook-dead',
  },
});
```

### 3. Set Up the Broker and Runner

```typescript
import 'reflect-metadata';
import { PgBoss } from 'pg-boss';
import { InjectKitRegistry } from 'injectkit';
import { ConsoleLogger, Logger } from '@maroonedsoftware/logger';
import { JobBroker, JobRunner, JobMonitor } from '@maroonedsoftware/jobbroker';
import {
  PgBossJobBroker,
  PgBossJobRunner,
  PgBossJobMonitor,
  PgBossJobRegistryMap,
  PgBossConnectionProvider,
} from '@maroonedsoftware/jobbroker/pgboss';

// Initialize pg-boss
const pgboss = new PgBoss('postgres://user:pass@localhost/mydb');

// Set up dependency injection registry
const diRegistry = new InjectKitRegistry();

diRegistry.register(PgBossJobRegistryMap).useInstance(registry);
diRegistry.register(PgBoss).useInstance(pgboss);
diRegistry.register(Logger).useClass(ConsoleLogger).asSingleton();
diRegistry.register(PgBossConnectionProvider).useClass(PgBossConnectionProvider).asSingleton();
diRegistry.register(JobBroker).useClass(PgBossJobBroker).asSingleton();
diRegistry.register(JobRunner).useClass(PgBossJobRunner).asSingleton();
diRegistry.register(JobMonitor).useClass(PgBossJobMonitor).asSingleton();

// Build the container
const container = diRegistry.build();

// Start the job runner (this also calls pgboss.start() internally)
const runner = container.get(JobRunner);
await runner.start();
```

pg-boss reports dropped connections and failed maintenance as `error` events, and Node ends the process when one has no listener. `runner.start()` attaches a listener that logs them. A process that only sends jobs, and starts pg-boss itself without a runner, must add its own before `pgboss.start()`:

```typescript
pgboss.on('error', error => logger.error(error));
```

### 4. Send Jobs

Use the broker to queue jobs for processing:

```typescript
const broker = container.get(JobBroker);

// Send an immediate job — returns the job id so you can reference it later
const id = await broker.send('send-email', {
  to: 'user@example.com',
  subject: 'Welcome!',
  body: 'Thanks for signing up.',
});

// Defer a job with a relative delay (Luxon Duration)...
await broker.send('send-email', payload, { startAfter: Duration.fromObject({ minutes: 5 }) });

// ...or until an absolute moment (Luxon DateTime)
await broker.send('send-email', payload, { startAfter: DateTime.now().plus({ hours: 2 }) });

// Group a job, so a worker's localGroupConcurrency can keep one group's jobs from overlapping
await broker.send('chat.reply', payload, { group: { id: conversationId } });

// Inspect a job's current state
const info = await broker.getJob('send-email', id); // { id, name, state, data } | null

// Cancel it (works whether it is still queued or already running)
await broker.cancel('send-email', id);

// Bring a cancelled job back, or remove it entirely
await broker.resume('send-email', id);
await broker.deleteJob('send-email', id);

// Schedule a recurring job programmatically
await broker.schedule('cleanup', '0 0 * * *', { olderThan: 30 });

// Remove a schedule
await broker.unschedule('cleanup');
```

### Keyed schedules

A job name holds one schedule per key, so one queue can carry many independent schedules, each with its own recurrence, payload and time zone. Scheduling again with the same name and key replaces that schedule and leaves the others alone. A recurrence is a cron expression or an RFC 5545 recurrence rule.

```typescript
// One schedule per routine on a single queue, evaluated in the owner's zone
await broker.schedule(
  'routine.run',
  'FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0',
  { routineId },
  {
    key: routineId,
    timeZone: 'America/Chicago',
    missed: 'skip', // or 'once': send one job for the latest occurrence missed while nothing was running
  },
);

// Read them back
const all = await broker.getSchedules('routine.run'); // JobSchedule[], ordered by key
const mine = await broker.getSchedules('routine.run', routineId); // [] when there is none

// Preview the next occurrences without storing anything (also validates the recurrence and zone)
const next = await broker.previewSchedule('FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=8;BYMINUTE=0', {
  timeZone: 'Europe/Paris',
  count: 3,
}); // DateTime[]

// Remove just this routine's schedule
await broker.unschedule('routine.run', routineId);
```

Without a key, `schedule` and `unschedule` target the name's single unkeyed schedule, exactly as before, so `unschedule(name)` never touches keyed schedules. With pg-boss, `schedule` and `unschedule` both run on the `PgBossConnectionProvider` executor, so inside a transaction they commit or roll back with it (see [Transactional enqueue](#transactional-enqueue)). `getSchedules` always reads through pg-boss's own pool, so it does not see a schedule written by a transaction that has not committed.

## Job execution scope and `JobContext`

Each job execution runs in its own scoped DI container, created from the root container and disposed once the execution settles. This is the job-side counterpart of the per-request scope `serverKitContextMiddleware` creates: a service registered `asScoped()` gets a fresh instance per job, and any container-owned disposables the execution created are released when it finishes.

The scope carries a `JobContext` describing the job in flight, so a job — or anything it depends on, however deep — can inject it instead of having the metadata threaded through by hand:

```typescript
import { Injectable } from 'injectkit';
import { Job, JobContext } from '@maroonedsoftware/jobbroker';

@Injectable()
class AuditLog {
  constructor(private readonly context: JobContext) {}

  record(message: string): void {
    logger.info({ jobId: this.context.id, queue: this.context.name }, message);
  }
}

@Injectable()
class SendEmailJob extends Job<EmailPayload> {
  constructor(private readonly audit: AuditLog) {
    super();
  }

  async run(payload: EmailPayload): Promise<void> {
    this.audit.record('sending'); // attributed to this job, no plumbing at the call site
  }
}
```

`JobContext` exposes `id`, `name` (the queue), `signal` (the same cancellation signal handed to `run`), and `expiresIn` when the backend reports a limit. There is deliberately no attempt/retry counter: pg-boss hands the work handler a bare job, and the retry count would cost an extra query per execution. Read it from `JobMonitor` when you need it.

**Register the token whenever anything injects it.** `Registry.build()` validates the dependency graph up front, and the runner's per-execution override cannot satisfy that check because it only exists at runtime, inside a scope:

```typescript
import { registerJobContext } from '@maroonedsoftware/jobbroker';

registerJobContext(diRegistry); // before diRegistry.build()
```

That registers a placeholder which the runner's scoped override shadows during a job. Resolving `JobContext` anywhere else — at boot, in a request, from a singleton — throws with an explanation rather than returning a stale or fake context. So a service that has to work both inside and outside a job should not depend on it directly.

## Cancelling jobs

`broker.cancel(name, id)` requests cancellation of a job **whatever state it is in**:

- A job that is still **queued** is marked cancelled and never picked up by a worker.
- A job that is **already running** is asked to stop. Cancellation is _cooperative_: the runner detects the cancellation and aborts the `AbortSignal` passed to the job's `run(payload, signal)`. Handlers must honor the signal (forward it to `fetch`/DB calls, or check `signal.aborted`) to actually stop. **A handler that ignores the signal runs to completion** — Node cannot forcibly terminate it.

Cancellation works **across processes**. `cancel` records the state change on the shared PostgreSQL row, and whichever worker process is running the job observes it. That observation is done by polling: while a job runs, `PgBossJobRunner` periodically looks the job up (via pg-boss `findJobs`) and aborts the signal once the state becomes `cancelled` (or the job is deleted). The poll cadence is configurable:

```typescript
const runner = container.get(JobRunner) as PgBossJobRunner;
runner.cancelPollIntervalSeconds = 2; // default 5; set to 0 to disable polling
```

Lower values reduce cancellation latency at the cost of one extra lookup query per running job per interval.

## Retry & dead-letter policy

By default a job that keeps failing is retried a couple of times and then marked `failed` — where it stays, with nothing draining it. For money-critical or webhook work you usually want an explicit retry budget, backoff between attempts, and a **dead-letter queue (DLQ)** so a job that exhausts its retries is preserved for inspection or replay instead of being dropped.

Declare a `JobQueuePolicy` on the registration, right where the job is mapped. Every field is optional, and durations are Luxon `Duration`s (mapped to whole seconds for pg-boss):

```typescript
import { Duration } from 'luxon';

registry.set('deliver-webhook', {
  job: DeliverWebhookJob,
  policy: {
    retryLimit: 5, // attempts before the job is failed / dead-lettered
    retryDelay: Duration.fromObject({ seconds: 30 }), // base delay between attempts
    retryBackoff: true, // grow the delay exponentially (with jitter) from retryDelay
    retryDelayMax: Duration.fromObject({ minutes: 10 }), // cap for the backoff curve
    expiresIn: Duration.fromObject({ minutes: 2 }), // a run is considered stuck after this
    deadLetter: 'deliver-webhook-dead', // where exhausted jobs land
  },
});
```

The policy is applied to the queue when `runner.start()` runs: an absent queue is **created** with these options, and an existing queue is **updated** to match, so changing a policy and restarting reconciles it. When a registration declares no policy, its queue is created exactly as before — this feature is fully backward-compatible.

**Dead-letter queues are auto-created.** If `deadLetter` names a queue that does not yet exist, the runner creates it (as a plain queue) before the source queue that references it, so you don't have to register a placeholder. If it is registered, it gets its own policy, whichever of the two is registered first. A DLQ you actually want to _drain_ is just another registered job whose name matches — give it its own handler (and, if you like, its own policy). A DLQ you only want to inspect can be left unregistered; jobs simply accumulate there for manual review or redrive.

To apply the same defaults to **every** queue without repeating them, set `defaultQueuePolicy` on the runner. Each queue's own policy is layered on top, so a field a queue sets wins over the default:

```typescript
const runner = container.get(JobRunner) as PgBossJobRunner;
runner.defaultQueuePolicy = {
  retryLimit: 3,
  retryBackoff: true,
  retryDelay: Duration.fromObject({ seconds: 10 }),
};
await runner.start();
```

Retry and dead-letter behavior is a **queue-level** concern here, not a per-`send` one: it is declared once where the job is registered rather than on each `broker.send(...)`. This matches how the mainstream backends model it (pg-boss `retryLimit`/`deadLetter`, SQS's redrive policy, Cloud Tasks' `maxAttempts`), none of which support per-message retry overrides — so `JobQueuePolicy` stays portable across backends.

## Permanent failures

Retries exist for failures that might not happen next time — a timeout, a rate limit, a deploy in progress. They are wasted on a job that can never succeed: a malformed payload, a `422` from a receiver that will reject the same body every time. A queue with `retryLimit: 5` and exponential backoff will spend hours re-running such a job before it finally dead-letters.

Throw a `PermanentJobError` to skip straight to the end:

```typescript
import { Job, PermanentJobError } from '@maroonedsoftware/jobbroker';

class DeliverWebhookJob extends Job<DeliverWebhookPayload> {
  async run(payload: DeliverWebhookPayload): Promise<void> {
    const parsed = webhookSchema.safeParse(payload);
    if (!parsed.success) {
      throw new PermanentJobError('Malformed webhook payload').withDetails({ issues: parsed.error.issues });
    }

    const response = await fetch(parsed.data.url, { method: 'POST', body: parsed.data.body });
    if (response.status === 422) {
      throw new PermanentJobError(`Receiver rejected the payload with ${response.status}`);
    }
    if (!response.ok) {
      throw new Error(`Delivery failed with ${response.status}`); // transient — let it retry
    }
  }
}
```

The job goes straight to the queue's `deadLetter` queue on its first attempt, with the error as its output, where [`JobMonitor`](#monitoring--draining-dead-letter-queues) can inspect or redrive it. A queue with no dead-letter queue simply fails the job terminally. Anything attached with `withDetails` is persisted alongside it — worth using, since that is what an operator reads when draining the queue.

The match is a direct `instanceof`, deliberately: it means "this handler declared the failure permanent", not "something permanent happened somewhere underneath". Wrapping a transient error in a `PermanentJobError` makes it permanent; a transient error that merely _has_ a `PermanentJobError` as its cause stays retryable.

## Worker concurrency

Out of the box each queue is consumed by a single worker fetching one job at a time — safe, and slow if a queue is busy. A `JobWorkerPolicy` on the registration says how much of this node's capacity the queue gets:

```typescript
import { Duration } from 'luxon';

registry.set('image.thumbnail', {
  job: ThumbnailJob,
  worker: {
    concurrency: 8, // run up to 8 of these at once on this node
    pollInterval: Duration.fromObject({ seconds: 1 }), // check for work this often when idle
  },
});
```

`concurrency` is the knob you want when a queue is falling behind. Each unit is an independent worker that fetches and settles its own job, so one job failing has no effect on its siblings.

`batchSize` is the other one, and it is **not** a synonym. It makes a single worker fetch that many jobs and hand them to the handler together, trading round trips for latency on any single job. Each job in the batch still settles on its own — the runner reports a per-job outcome, so one poison message fails, retries, and dead-letters alone while its siblings complete normally. Reach for it when the work is batch-shaped; prefer `concurrency` when you simply want more throughput.

The policy is applied when `runner.start()` registers the worker. Nothing is stored on the queue — this configures _this process_, so two nodes consuming the same queue may legitimately use different values, and changing one takes effect on the next runner start rather than for everyone at once. That is the difference from `JobQueuePolicy`, which is queue state and does apply to everyone.

As with queue policies, `defaultWorkerPolicy` on the runner sets a baseline for every queue, and each queue's own `worker` is layered on top field-by-field:

```typescript
const runner = container.get(JobRunner) as PgBossJobRunner;
runner.defaultWorkerPolicy = { concurrency: 4 };
await runner.start();
```

When a registration declares no worker policy and no default is set, pg-boss's own defaults apply: one worker, one job per fetch.

### Ordering within a group

Some queues must keep one key's jobs in order (the replies in one conversation, the updates to one account) without making every other key wait. Send each job with a `group`, and give the worker a `groupConcurrency`:

```typescript
registry.set('chat.reply', {
  job: ChatReplyJob,
  worker: {
    concurrency: 3, // three jobs at once on this node...
    groupConcurrency: 1, // ...but never two from the same conversation, on any node
  },
});

await broker.send('chat.reply', { conversationId, messageId }, { group: { id: conversationId } });
```

`groupConcurrency` is counted in the database, so the limit spans every node consuming the queue: with a limit of 1, one conversation's jobs run one after another while other conversations run alongside them. When workers fetch at the same moment, a fetch can briefly claim more of a group's jobs than the limit allows, but pg-boss counts the group again once its claim commits and puts the extra jobs back before any handler sees them. Its limit is each worker's own value, so give every node the same one. The one way past it is a queue created outside the runner with a pg-boss policy that caps queued jobs per key, such as `stately`: when a key's queued slot has filled since the claim, pg-boss cannot put the job back and it runs over the limit.

`localGroupConcurrency` is the in-process alternative. The node's own workers count their running jobs, so the limit is exact on that node and costs no extra queries, but it does not coordinate across nodes: two nodes consuming the queue can each run one of a group's jobs at the same time. Use it when a single node consumes the queue, or to cap what one node takes on per group.

The two cannot be combined: pg-boss accepts only one, and the runner refuses to start if a queue's effective policy (its own `worker` merged over `defaultWorkerPolicy`) sets both. A queue can clear one it inherits from the default by setting that field to `undefined`. Jobs sent without a `group` are limited by neither.

A group may also carry a `tier`, and either limit may give tiers their own values: `{ default: 1, tiers: { priority: 3 } }` lets a group sent with `group: { id, tier: 'priority' }` run three at once while every other group runs one.

> `concurrency` maps to pg-boss `localConcurrency`, `localGroupConcurrency` and `groupConcurrency` to the pg-boss options of the same names, a send's `group` to pg-boss's `group` job option, and per-job settlement to `perJobResults`, all of which the package's peer floor (**pg-boss >= 12.38.2**) guarantees.

## Monitoring & draining dead-letter queues

Capturing a poison message is only half the job: a consumer needs to see what landed in a dead-letter queue and act on it. `JobMonitor` is the operator-side companion to `JobBroker` (produce) and `JobRunner` (consume) — it reads queue depth, lists the stuck jobs, and remediates them. Unlike the broker, it operates on **any queue name and does not require the queue to be registered**, because a dead-letter queue is often an unregistered sink with no worker of its own.

```typescript
const monitor = container.get(JobMonitor);

// Observe — poll depth/health (e.g. from a reconciliation cron) to alert on a growing DLQ
const stats = await monitor.getQueueStats('deliver-webhook-dead');
// stats: { name, queued, active, failed, total } | null (null when the queue does not exist)

if (stats && stats.total > 0) {
  // Retrieve — inspect the poison messages (id, state, original payload)
  const stuck = await monitor.listJobs<WebhookPayload>('deliver-webhook-dead');
  logger.warn(`${stuck.length} webhooks in the dead-letter queue`, { ids: stuck.map(j => j.id) });

  // Act — move them back to their original source queue to reprocess, oldest first, rate-limited
  const moved = await monitor.redrive('deliver-webhook-dead', { limit: 100 });

  // ...or discard a specific unrecoverable message
  await monitor.deleteJob('deliver-webhook-dead', stuck[0].id);
}
```

| Method                        | Description                                                                                         |
| ----------------------------- | --------------------------------------------------------------------------------------------------- |
| `getQueueStats(name)`         | Point-in-time `{ name, queued, active, failed, total }`, or `null` if the queue does not exist.     |
| `listJobs<P>(name, options?)` | List retained jobs as `JobInfo<P>[]`; filter by `id`, partial `data`, or `queuedOnly`.              |
| `redrive(name, options?)`     | Move dead-lettered jobs back to their source (or a `destination`), oldest first; returns count.     |
| `deleteJob(name, id)`         | Permanently discard one or more jobs (no registry check, so DLQ sinks are serviceable).             |
| `retryJob(name, id)`          | Re-attempt failed jobs **in place**; for a DLQ sink prefer `redrive`, which moves them to a worker. |

`redrive` returns each job to the queue it was dead-lettered from by default, so a worker can process it again. Pass `destination` to funnel everything into one queue, `sourceName` to drain just one source's jobs from a shared DLQ, and `limit` to move in controlled batches. All operations source their pg-boss `db` executor from `PgBossConnectionProvider`, so a remediation can run inside a transaction when you override the provider (see [Transactional enqueue](#transactional-enqueue)).

### Backend portability

`cancel`, `resume`, `deleteJob`, and `getJob` are best-effort by contract: a backend that cannot honor an operation throws `NotSupportedError` rather than silently doing nothing. `JobState` (`created | retry | active | completed | cancelled | failed`) is the normalized, lowest-common-denominator lifecycle; alternative backends map their native states to the nearest value. The bundled pg-boss backend supports every operation.

`send`'s `startAfter` is deliberately expressed as _intent_ (a relative `Duration` or an absolute `DateTime`), not a wire format, so it maps cleanly onto each backend's native deferral mechanism — pg-boss `startAfter` (unbounded), SQS `DelaySeconds` (max 15 minutes), Cloud Tasks `scheduleTime` (up to 30 days). A backend that cannot honor a requested delay (e.g. an SQS backend asked for a 1-hour delay) throws `NotSupportedError` rather than clamping silently.

## API Reference

### `Job<Payload>`

Abstract base class for job handlers.

| Method                                                       | Description                                                                             |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `run(payload: Payload, signal?: AbortSignal): Promise<void>` | Execute the job. `signal` is aborted on cancellation/shutdown; honoring it is optional. |

### `JobContext`

Injection token describing the job execution in flight, registered by the runner in the per-execution scoped container. See [Job execution scope and `JobContext`](#job-execution-scope-and-jobcontext).

| Property               | Description                                                                  |
| ---------------------- | ---------------------------------------------------------------------------- |
| `id: string`           | Backend-assigned job id, matching what `JobBroker.send` returned.            |
| `name: string`         | Queue the job was dequeued from, which is also its registered job name.      |
| `signal: AbortSignal`  | Aborted on cancellation or runner shutdown; the same signal passed to `run`. |
| `expiresIn?: Duration` | How long the backend allows this execution to run, when it reports a limit.  |

`registerJobContext(registry)` registers the token so `build()`'s dependency validation passes. Required whenever a registered service injects `JobContext`.

### `JobBroker`

Abstract base class for sending, cancelling, and inspecting jobs. Operations a backend cannot honor throw `NotSupportedError`.

| Method                                                                                                    | Description                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `send<P>(name: string, payload: P, options?: JobSendOptions): Promise<string>`                            | Queue a job; resolves with the new job id. Pass `options.startAfter` (a Luxon `Duration` or `DateTime`) to defer it, or `options.group` to group it |
| `schedule<P>(name: string, recurrence: string, payload?: P, options?: JobScheduleOptions): Promise<void>` | Create or replace a recurring schedule on a cron expression or RFC 5545 recurrence rule. `options` take `key`, `timeZone` and `missed`              |
| `unschedule(name: string, key?: string): Promise<void>`                                                   | Remove the schedule with that key, or the unkeyed one when `key` is omitted                                                                         |
| `getSchedules<P>(name: string, key?: string): Promise<JobSchedule<P>[]>`                                  | List a name's schedules, or the one with `key`                                                                                                      |
| `previewSchedule(recurrence: string, options?: JobSchedulePreviewOptions): Promise<DateTime[]>`           | Next occurrences of a recurrence, without storing anything. `options` take `timeZone`, `from` and `count`                                           |
| `cancel(name: string, id: string \| string[]): Promise<void>`                                             | Request cancellation of queued or running jobs (cooperative)                                                                                        |
| `resume(name: string, id: string \| string[]): Promise<void>`                                             | Re-queue previously cancelled jobs                                                                                                                  |
| `deleteJob(name: string, id: string \| string[]): Promise<void>`                                          | Permanently delete jobs                                                                                                                             |
| `getJob<P>(name: string, id: string): Promise<JobInfo<P> \| null>`                                        | Look up a job's current state, or `null` if it does not exist                                                                                       |

### `JobScheduleOptions` / `JobSchedule<Payload>` / `JobSchedulePreviewOptions`

`JobScheduleOptions` is `{ key?, timeZone?, missed?: 'skip' | 'once' }`. `JobSchedule` is the backend-agnostic schedule `getSchedules` returns: `{ name, key, recurrence, timeZone, payload? }`, with `key` `''` for the unkeyed schedule and `timeZone` `'UTC'` when none was given. `JobSchedulePreviewOptions` is `{ timeZone?, from?: DateTime, count? }`.

### `JobInfo<Payload>` / `JobState`

Backend-agnostic snapshot returned by `getJob`. `JobInfo` has `id`, `name`, `state`, and `data`. `JobState` is one of `created`, `retry`, `active`, `completed`, `cancelled`, or `failed`.

### `JobRunner`

Abstract base class for processing jobs from the queue.

| Method                   | Description                |
| ------------------------ | -------------------------- |
| `start(): Promise<void>` | Start processing jobs      |
| `stop(): Promise<void>`  | Gracefully stop processing |

### `JobMonitor`

Abstract base class for observing queues and remediating dead-letter queues. Operates on raw queue names (no registry check). Operations a backend cannot honor throw `NotSupportedError`. See [Monitoring & draining dead-letter queues](#monitoring--draining-dead-letter-queues).

| Method                                                                        | Description                                                                      |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `getQueueStats(name: string): Promise<JobQueueStats \| null>`                 | Queue depth/health counts, or `null` if the queue does not exist                 |
| `listJobs<P>(name: string, options?: JobQueryOptions): Promise<JobInfo<P>[]>` | List retained jobs, optionally filtered by `id`, `data`, or `queuedOnly`         |
| `redrive(name: string, options?: JobRedriveOptions): Promise<number>`         | Move dead-lettered jobs back to source (or a `destination`); returns count moved |
| `deleteJob(name: string, id: string \| string[]): Promise<void>`              | Permanently discard jobs                                                         |
| `retryJob(name: string, id: string \| string[]): Promise<void>`               | Re-attempt failed jobs in place                                                  |

`JobQueueStats` is `{ name, queued, active, failed, total }`. `JobQueryOptions` is `{ id?, data?, queuedOnly? }`. `JobRedriveOptions` is `{ destination?, sourceName?, limit? }`.

### `PgBossJobRegistryMap`

A `Map<string, Identifier<Job> | PgBossJobRegistration>` for registering jobs.

Entries can be either:

- A job class identifier (for on-demand jobs)
- A `PgBossJobRegistration` object (for scheduled jobs, jobs with a queue policy, or both)

### `PgBossJobRegistration`

Configuration object for a job. Only `job` is required, so it covers on-demand jobs (`{ job }`), scheduled jobs (`{ job, cron }`), and either with a retry/dead-letter policy and/or a worker policy attached.

| Property | Type              | Description                                                                                                                                                                |
| -------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `job`    | `Identifier<Job>` | The job class identifier to instantiate when the job runs.                                                                                                                 |
| `cron`   | `string`          | Optional cron expression defining when the job should run. The schedule is stored in PostgreSQL, so removing `cron` does not stop it: call `broker.unschedule(name)` once. |
| `policy` | `JobQueuePolicy`  | Optional per-queue retry and dead-letter policy for the job's queue.                                                                                                       |
| `worker` | `JobWorkerPolicy` | Optional per-queue worker policy for this node — concurrency and batching.                                                                                                 |

### `JobQueuePolicy`

Backend-agnostic per-queue retry and dead-letter policy (see [Retry & dead-letter policy](#retry--dead-letter-policy)). Every field is optional; durations are Luxon `Duration`s.

| Property        | Type       | Description                                                                          |
| --------------- | ---------- | ------------------------------------------------------------------------------------ |
| `retryLimit`    | `number`   | Attempts before a job is failed (and dead-lettered, if `deadLetter` is set).         |
| `retryDelay`    | `Duration` | Delay before retrying; the base of the curve when `retryBackoff` is on.              |
| `retryBackoff`  | `boolean`  | Grow the retry delay exponentially (with jitter) from `retryDelay` instead of fixed. |
| `retryDelayMax` | `Duration` | Upper bound on the backoff delay. Only used when `retryBackoff` is on.               |
| `expiresIn`     | `Duration` | How long a run may take before it is considered stuck and made eligible for retry.   |
| `deadLetter`    | `string`   | Name of the dead-letter queue that receives jobs which exhaust their retries.        |

### `JobWorkerPolicy`

Per-queue worker throughput, declared on the registration's `worker` field or runner-wide via `defaultWorkerPolicy`. All fields optional.

| Field                   | Type                                                            | Meaning                                                                                                                          |
| ----------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `concurrency`           | `number`                                                        | Jobs this node may run at once for the queue. Each unit settles its own job.                                                     |
| `batchSize`             | `number`                                                        | Jobs fetched per trip and handed to the handler as one batch, settled as a unit.                                                 |
| `pollInterval`          | `Duration`                                                      | How long a worker waits between fetches while idle. Passed through unrounded.                                                    |
| `localGroupConcurrency` | `number \| { default: number; tiers?: Record<string, number> }` | Jobs of one `group` that may run at once on this node, counted in process. Not coordinated across nodes.                         |
| `groupConcurrency`      | `number \| { default: number; tiers?: Record<string, number> }` | Jobs of one `group` that may run at once across all nodes, counted in the database. Not combinable with `localGroupConcurrency`. |

Configures the worker this process starts, not the queue. See [Worker concurrency](#worker-concurrency).

### `PermanentJobError`

`extends ServerkitError`. Thrown by a job to declare its failure permanent: the remaining retries are skipped and the job dead-letters immediately. See [Permanent failures](#permanent-failures).

| Signature                                                               | Description                                                                                               |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `new PermanentJobError(message: string, options?: { cause?: unknown })` | `message` says why the job can never succeed. Chain `withDetails` to persist context on the job's output. |

### `PgBossJobBroker`

Concrete `JobBroker` implementation backed by pg-boss. Constructor signature: `new PgBossJobBroker(registrations: PgBossJobRegistryMap, pgboss: PgBoss, connectionProvider: PgBossConnectionProvider)`. Every operation sources its pg-boss `db` executor from the injected `PgBossConnectionProvider`. Typically resolved through the DI container rather than instantiated directly.

### `PgBossConnectionProvider`

Supplies the pg-boss `db` executor used when enqueuing or scheduling jobs.

| Method                        | Description                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `executor(): Db \| undefined` | The executor to run job-insert SQL against; `undefined` uses pg-boss's own pool. |

The default implementation returns `undefined`, so pg-boss uses its own connection pool (standard, non-transactional behavior). Override it on a request-scoped DI container to return a transaction-bound executor and enqueue jobs atomically with the surrounding database transaction — see [Transactional enqueue](#transactional-enqueue).

### `KyselyTransactionConnectionProvider`

`PgBossConnectionProvider` bound to an active Kysely transaction. Constructor signature: `new KyselyTransactionConnectionProvider(trx: KyselyLike)`. Register it as a request-scoped override of `PgBossConnectionProvider` and every enqueue performed during the request inserts on the transaction's connection, so the job row and the surrounding writes commit or roll back together.

The constructor takes `KyselyLike`, a structural type satisfied by both `Kysely<DB>` and `Transaction<DB>` with no type argument or cast. Declaring it structurally means the package has no dependency on `kysely`, not even an optional peer.

Plugins are stripped (`withoutPlugins()`) before the transaction is adapted: pg-boss runs raw SQL straight through `executeQuery`, so a column-rewriting plugin on the caller's instance would corrupt pg-boss's own result columns. The stripped instance shares the same connection-bound executor, so atomicity is preserved.

## Transactional enqueue

By default a job row is inserted on pg-boss's own connection, so it commits independently of any database work happening in the same request. To make an enqueue commit (or roll back) together with your business writes, override `PgBossConnectionProvider` in the request scope so its `executor()` returns the active transaction's connection.

For Kysely, `KyselyTransactionConnectionProvider` does this for you:

```typescript
import { PgBossConnectionProvider, KyselyTransactionConnectionProvider } from '@maroonedsoftware/jobbroker/pgboss';

// Inside a transaction, bind the provider on the scoped container before resolving the broker:
await repository.withTransaction(async trx => {
  scopedContainer.override(PgBossConnectionProvider, new KyselyTransactionConnectionProvider(trx));

  await doBusinessWrites(trx);
  await scopedContainer.get(JobBroker).send('send-email', { to: 'user@example.com' });
  // The job row and the business writes commit together.
});
```

For the other query builders, pg-boss ships adapters (`fromKnex`, `fromDrizzle`, `fromPrisma`) that wrap a transaction into the executor shape pg-boss expects. Subclass the provider yourself:

```typescript
import { fromKnex } from 'pg-boss';
import { PgBossConnectionProvider } from '@maroonedsoftware/jobbroker/pgboss';

class KnexTransactionConnectionProvider extends PgBossConnectionProvider {
  constructor(private readonly trx: Knex.Transaction) {
    super();
  }

  override executor() {
    return fromKnex(this.trx);
  }
}
```

### `PgBossJobRunner`

Concrete `JobRunner` implementation backed by pg-boss. Constructor signature: `new PgBossJobRunner(container: Container, registrations: PgBossJobRegistryMap, pgboss: PgBoss, logger: Logger)`. Calls `pgboss.start()` during `start()` and `pgboss.stop()` during `stop()`. Typically resolved through the DI container rather than instantiated directly.

Each job execution runs in its own scoped container carrying a `JobContext`, created from the injected root container via `createScopedContainer()` and disposed once the execution settles — see [Job execution scope and `JobContext`](#job-execution-scope-and-jobcontext). Resolving a scoped registration from the root would instead cache it at the root for the lifetime of the process, where it would be shared by every job and inherited by every scope created later.

Exposes a `cancelPollIntervalSeconds` property (default `5`) that controls how often a running job is polled for cancellation; set it to `0` to disable polling. See [Cancelling jobs](#cancelling-jobs).

Also exposes an optional `defaultQueuePolicy` (a `JobQueuePolicy`) applied beneath every queue's own policy, so all queues can share retry/dead-letter defaults without repeating them. See [Retry & dead-letter policy](#retry--dead-letter-policy).

Exposes an optional `defaultWorkerPolicy` (a `JobWorkerPolicy`) applied beneath every queue's own `worker` policy, so all queues can share a concurrency or poll-interval baseline. See [Worker concurrency](#worker-concurrency).

### `PgBossJobMonitor`

Concrete `JobMonitor` implementation backed by pg-boss. Constructor signature: `new PgBossJobMonitor(pgboss: PgBoss, connectionProvider: PgBossConnectionProvider)`. Reads and remediates queues via pg-boss's `getQueue`, `findJobs`, `redrive`, `deleteJob`, and `retry`, sourcing the `db` executor from the injected `PgBossConnectionProvider` (so remediation can be transactional). Does not consult the job registry, so it works on unregistered dead-letter sinks. Typically resolved through the DI container rather than instantiated directly.

## Graceful Shutdown

Ensure you stop the runner during application shutdown:

```typescript
process.on('SIGTERM', async () => {
  await runner.stop(); // Stops pg-boss internally
  process.exit(0);
});
```

## Peer Dependencies

- `pg-boss` ^12.38.2 - PostgreSQL-based job queue
- `reflect-metadata` - Required by InjectKit for decorator metadata

## License

MIT — see [LICENSE](./LICENSE).
