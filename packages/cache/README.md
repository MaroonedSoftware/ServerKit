# @maroonedsoftware/cache

Cache abstraction for ServerKit. Provides a DI-friendly `CacheProvider` interface, a production-ready ioredis implementation, and an `IdempotencyStore` for de-duplicating at-least-once deliveries.

## Installation

```bash
pnpm add @maroonedsoftware/cache ioredis
```

`ioredis` is an optional peer dependency — install it only if you use the bundled
backend. The `ioredis` backend lives behind a subpath export so importing the core
(`@maroonedsoftware/cache`) never loads it:

| Import                            | Contents               | Pulls in      |
| --------------------------------- | ---------------------- | ------------- |
| `@maroonedsoftware/cache`         | `CacheProvider`        | nothing extra |
| `@maroonedsoftware/cache/ioredis` | `IoRedisCacheProvider` | `ioredis`     |

## Usage

### 1. Bind the provider in your DI container

```typescript
import { Redis } from 'ioredis';
import { CacheProvider } from '@maroonedsoftware/cache';
import { IoRedisCacheProvider } from '@maroonedsoftware/cache/ioredis';

container.bind(Redis).toConstantValue(new Redis(process.env.REDIS_URL));
container.bind(CacheProvider).to(IoRedisCacheProvider);
```

### 2. Inject and use

```typescript
import { Injectable } from 'injectkit';
import { Duration } from 'luxon';
import { CacheProvider } from '@maroonedsoftware/cache';

@Injectable()
class SessionService {
  constructor(private readonly cache: CacheProvider) {}

  async store(sessionId: string, data: string) {
    await this.cache.set(sessionId, data, Duration.fromObject({ hours: 1 }));
  }

  async load(sessionId: string) {
    return await this.cache.get(sessionId);
  }

  async refresh(sessionId: string, data: string) {
    // Overwrites the value but keeps the original TTL
    await this.cache.update(sessionId, data);
  }

  async revoke(sessionId: string) {
    await this.cache.delete(sessionId);
  }
}
```

## API

### `CacheProvider` (abstract)

Base class to extend when implementing a custom cache backend.

| Method       | Signature                                                                         | Description                                                                                                                           |
| ------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `get`        | `(key: string) => Promise<string \| null>`                                        | Returns the stored value or `null` if absent/expired.                                                                                 |
| `set`        | `(key: string, value: string, ttl: Duration) => Promise<void>`                    | Stores a value with an explicit TTL.                                                                                                  |
| `add`        | `(key: string, value: string, options?: { ttl?: Duration }) => Promise<boolean>`  | Atomic set-if-absent claim primitive; returns `true` if the key was created, `false` if it already existed.                           |
| `update`     | `(key: string, value: string, ttl?: Duration) => Promise<void>`                   | Overwrites an existing value; omit `ttl` to preserve the original expiry. Never creates one, so an expired or deleted key stays gone. |
| `delete`     | `(key: string) => Promise<string \| null>`                                        | Removes the entry and returns the key, or `null` if it didn't exist.                                                                  |
| `take`       | `(key: string) => Promise<string \| null>`                                        | Atomic get-and-delete for single-use entries; at most one concurrent caller receives the value.                                       |
| `setAdd`     | `(key: string, member: string, options?: { ttl?: Duration }) => Promise<boolean>` | Atomically adds a member to a set; `ttl` extends the set's expiry but never shortens it. `true` if added.                             |
| `setRemove`  | `(key: string, member: string) => Promise<boolean>`                               | Atomically removes a member from a set; `true` if it was present. An emptied set is removed.                                          |
| `setMembers` | `(key: string) => Promise<string[]>`                                              | Every member of a set, or `[]` if it does not exist.                                                                                  |

### `IoRedisCacheProvider`

Concrete `CacheProvider` backed by [ioredis](https://github.com/redis/ioredis). Requires an `ioredis` `Redis` instance injected via the DI container.

- Uses Redis `EX` for TTL-bearing writes (TTLs are clamped to a minimum of 1 whole second, since `EX` is integer-only).
- `add` uses `SET … NX` so the claim is atomic across concurrent callers.
- `update` uses `SET … XX`, with `KEEPTTL` when no TTL is given, so an entry that has since expired or been deleted is not resurrected.
- `setAdd` runs `SADD` and the expiry extension in one Lua script, so the set is never seen with the member but without its TTL. `setRemove` is `SREM`, `setMembers` is `SMEMBERS`.
- `take` uses `GETDEL`, which needs Redis 6.2 or later.

### `IdempotencyStore` (abstract) and `CacheIdempotencyStore`

De-duplicates at-least-once deliveries (webhooks, retried queue messages) keyed by a stable, source-provided id. `CacheIdempotencyStore` is the default implementation, backed by `CacheProvider.add` as its atomic claim primitive.

```typescript
import { CacheProvider, IdempotencyStore, CacheIdempotencyStore } from '@maroonedsoftware/cache';

container.bind(CacheProvider).to(IoRedisCacheProvider);
container.bind(IdempotencyStore).to(CacheIdempotencyStore);

// Run side-effecting work at most once per key, across processes.
const outcome = await store.deduplicate(`slack:event:${eventId}`, async () => {
  await processEvent();
});

switch (outcome.status) {
  case 'processed':
    /* ran; outcome.result holds the return value */
    if (outcome.recordError) logger.warn('completion was not recorded', outcome.recordError);
    break;
  case 'duplicate':
    /* already claimed elsewhere — skip, still ack the source */ break;
  case 'dropped':
    /* dead-lettered after repeated failures — ack + alert */ break;
}
```

`deduplicate(key, work, options?)` claims the key (short-lived in-flight marker via `add`), runs `work`, then records a completed marker retained for `retentionTtl`. If `work` throws, the claim is released so the source's next redelivery can retry — until the failure count reaches `maxAttempts`, at which point the key is dead-lettered (`dropped`) rather than reprocessed forever.

A cache error never changes what happened to `work`. Once `work` has succeeded the outcome is `processed`; if the completed marker still cannot be written after three tries, the outcome carries `recordError` and the in-flight claim stays until `inFlightTtl` runs out. Ack success as usual, and log it. If `work` failed, its own error is thrown. An error while claiming, before `work` runs, is thrown so that the source redelivers.

| Option         | Default   | Purpose                                                                             |
| -------------- | --------- | ----------------------------------------------------------------------------------- |
| `inFlightTtl`  | 5 minutes | Lifetime of the in-flight claim; must exceed the slowest `work`.                    |
| `retentionTtl` | 24 hours  | How long the completed/dead marker is kept; size to the source's redelivery window. |
| `maxAttempts`  | 5         | Failures before an event is dead-lettered.                                          |

## Custom implementations

Extend `CacheProvider` to add your own backend (in-memory, Memcached, etc.):

```typescript
import { Injectable } from 'injectkit';
import { Duration } from 'luxon';
import { CacheProvider } from '@maroonedsoftware/cache';

@Injectable()
export class InMemoryCacheProvider extends CacheProvider {
  private readonly store = new Map<string, { value: string; expiresAt: number }>();

  async get(key: string) {
    const entry = this.store.get(key);
    if (!entry || Date.now() > entry.expiresAt) return null;
    return entry.value;
  }

  async set(key: string, value: string, ttl: Duration) {
    this.store.set(key, { value, expiresAt: Date.now() + ttl.as('milliseconds') });
  }

  // No await between the check and the write, so concurrent callers cannot both win.
  async add(key: string, value: string, options?: { ttl?: Duration }) {
    const existing = this.store.get(key);
    if (existing && Date.now() <= existing.expiresAt) return false;
    this.store.set(key, { value, expiresAt: options?.ttl ? Date.now() + options.ttl.as('milliseconds') : Infinity });
    return true;
  }

  async update(key: string, value: string, ttl?: Duration) {
    const existing = this.store.get(key);
    // Never create: a deleted or expired entry has to stay gone.
    if (!existing || Date.now() > existing.expiresAt) return;
    this.store.set(key, { value, expiresAt: ttl ? Date.now() + ttl.as('milliseconds') : existing.expiresAt });
  }

  async delete(key: string) {
    return this.store.delete(key) ? key : null;
  }

  // Read and delete before any await, so two concurrent takes cannot both get the value.
  async take(key: string) {
    const entry = this.store.get(key);
    this.store.delete(key);
    return entry && Date.now() <= entry.expiresAt ? entry.value : null;
  }

  // add, setAdd, setRemove, and setMembers omitted for brevity. Each must be atomic.
}
```

## License

MIT — see [LICENSE](./LICENSE).
