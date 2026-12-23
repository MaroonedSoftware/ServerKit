import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable } from 'injectkit';
import { Duration } from 'luxon';
import { CacheProvider } from './cache.provider.js';

/**
 * Outcome of an {@link IdempotencyStore.deduplicate} call.
 *
 * - `processed` — this call owned the key and ran `work`; `result` is its return value.
 *   `recordError` is set when the work succeeded but the cache would not store the completed
 *   marker: still ack success, and log it, since a redelivery after `inFlightTtl` would run again.
 * - `duplicate` — the key was already claimed (in-flight, completed, or dead-lettered);
 *   `work` was NOT run. The caller should still ack success so the source stops redelivering.
 * - `dropped` — `work` has now failed `maxAttempts` times; the event is dead-lettered and
 *   will be treated as a `duplicate` on any future redelivery. `work` will not run again.
 *   The caller should ack success (stop the retry storm) and surface `dropped` for alerting.
 */
export type IdempotencyOutcome<T> =
  { status: 'processed'; result: T; recordError?: unknown } | { status: 'duplicate' } | { status: 'dropped'; attempts: number };

/**
 * Per-call tuning for {@link IdempotencyStore.deduplicate}.
 */
export interface IdempotencyOptions {
  /**
   * How long the in-flight claim lives while `work` runs. A redelivery arriving within this
   * window is treated as a `duplicate`. Must comfortably exceed the slowest expected `work`
   * duration; if `work` outlives it a concurrent redelivery can re-claim and double-process.
   * @default 5 minutes
   */
  inFlightTtl?: Duration;
  /**
   * How long the completed/dead marker is retained after `work` settles. Size this to at least
   * the source platform's redelivery window (e.g. Slack ~1h, WhatsApp/Telegram hours).
   * @default 24 hours
   */
  retentionTtl?: Duration;
  /**
   * Maximum number of times `work` may fail for a given key before the event is dead-lettered
   * (subsequent calls return `dropped` without running `work`). Prevents a poison event from
   * being reprocessed forever by an at-least-once source.
   * @default 5
   */
  maxAttempts?: number;
}

const STATE_INFLIGHT = 'inflight';
const STATE_COMPLETED = 'completed';
const STATE_DEAD = 'dead';

const DEFAULT_IN_FLIGHT_TTL = Duration.fromObject({ minutes: 5 });
const DEFAULT_RETENTION_TTL = Duration.fromObject({ hours: 24 });
const DEFAULT_MAX_ATTEMPTS = 5;

/** Waits before the second and third try of a cache call made after `work` has run. */
const CACHE_RETRY_DELAYS = [Duration.fromMillis(50), Duration.fromMillis(200)];

/** Runs a cache call up to three times, and reports the last error instead of throwing it. */
const retryCache = async <T>(call: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      const delay = CACHE_RETRY_DELAYS[attempt];
      if (!delay) return { ok: false, error };
      await sleep(delay.toMillis());
    }
  }
};

/**
 * De-duplicates at-least-once deliveries (webhooks, queue messages, retried commands) keyed by
 * a caller-supplied stable id. Wrap the side-effecting work in {@link deduplicate}: the first
 * caller for a key runs it, concurrent/subsequent callers for the same key are told it is a
 * `duplicate`, and an event that keeps failing is eventually dead-lettered.
 *
 * This is an abstract token so it can be bound in DI and swapped for alternative backends;
 * {@link CacheIdempotencyStore} is the default {@link CacheProvider}-backed implementation.
 *
 * @example
 * ```typescript
 * container.bind(IdempotencyStore).to(CacheIdempotencyStore);
 * ```
 */
@Injectable()
export abstract class IdempotencyStore {
  /**
   * Runs `work` at most once per `key`, coordinating across processes via the backing store.
   *
   * @param key     - Stable, source-provided id for the event (e.g. `slack:event:{event_id}`).
   *   Include a tenant/bot scope where the raw id is not globally unique.
   * @param work    - The side-effecting work to run exactly once for this key.
   * @param options - Optional {@link IdempotencyOptions} TTL/attempt overrides.
   * @returns An {@link IdempotencyOutcome}: `processed` (ran, with result), `duplicate` (skipped),
   *   or `dropped` (dead-lettered after repeated failures).
   */
  abstract deduplicate<T>(key: string, work: () => Promise<T>, options?: IdempotencyOptions): Promise<IdempotencyOutcome<T>>;
}

/**
 * {@link CacheProvider}-backed {@link IdempotencyStore}. Uses the provider's atomic
 * {@link CacheProvider.add} (set-if-absent) as the claim primitive, so concurrent callers race
 * and exactly one wins. Keys are namespaced under `idempotency:` and a per-key attempt counter
 * (`…:attempts`) survives claim releases so the poison-event cap is enforced across redeliveries.
 *
 * Semantics on failure: when `work` throws, the claim is released so the source's next redelivery
 * legitimately reprocesses — until the failure count reaches `maxAttempts`, at which point the key
 * is dead-lettered (`dropped`) and no longer reprocessed.
 *
 * A cache error never changes the outcome of `work`. After a success it is reported as
 * `recordError` on a `processed` outcome; after a failure the error from `work` is rethrown. An
 * error while claiming, before `work` runs, is thrown, so that the source redelivers.
 */
@Injectable({ deps: [CacheProvider] })
export class CacheIdempotencyStore extends IdempotencyStore {
  constructor(private readonly cache: CacheProvider) {
    super();
  }

  async deduplicate<T>(key: string, work: () => Promise<T>, options: IdempotencyOptions = {}): Promise<IdempotencyOutcome<T>> {
    const inFlightTtl = options.inFlightTtl ?? DEFAULT_IN_FLIGHT_TTL;
    const retentionTtl = options.retentionTtl ?? DEFAULT_RETENTION_TTL;
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;

    const stateKey = this.stateKey(key);

    // Unique to this call, so that a call which outlives its claim cannot release or overwrite
    // whatever a later delivery has since written under the same key.
    const claim = `${STATE_INFLIGHT}:${randomUUID()}`;

    // Atomically claim the key. If another caller already holds it (in-flight, completed, or
    // dead), this delivery is a duplicate and `work` must not run.
    const claimed = await this.cache.add(stateKey, claim, { ttl: inFlightTtl });
    if (!claimed) {
      return { status: 'duplicate' };
    }

    let result: T;
    try {
      result = await work();
    } catch (error) {
      return await this.settleFailure(key, claim, error, retentionTtl, maxAttempts);
    }

    // `work` has succeeded, so from here no cache error may surface as a failure or release the
    // claim: either would have the source redeliver and the work run a second time.
    // `set` (not `update`), so the marker lands even if the in-flight claim expired meanwhile.
    const recorded = await retryCache(() => this.cache.set(stateKey, STATE_COMPLETED, retentionTtl));
    if (!recorded.ok) {
      return { status: 'processed', result, recordError: recorded.error };
    }
    // Best effort: with the key completed the counter is never read again, and it expires by itself.
    await this.cache.delete(this.attemptsKey(key)).catch(() => undefined);
    return { status: 'processed', result };
  }

  /**
   * Counts a failed run, then dead-letters the key or releases it for the next redelivery. The
   * error `work` threw is what the caller sees, whatever the cache does.
   */
  private async settleFailure(
    key: string,
    claim: string,
    error: unknown,
    retentionTtl: Duration,
    maxAttempts: number,
  ): Promise<{ status: 'dropped'; attempts: number }> {
    const stateKey = this.stateKey(key);
    const attempts = await this.recordFailure(key, retentionTtl);

    const state = await retryCache(() => this.cache.get(stateKey));
    // Unreadable: leave the claim to expire, rather than risk deleting a completed marker.
    if (!state.ok) throw error;
    // The claim expired and another delivery took the key. It decides the outcome now.
    if (state.value !== null && state.value !== claim) throw error;

    if (attempts !== undefined && attempts >= maxAttempts) {
      // Poison event: dead-letter it so future redeliveries are dropped rather than reprocessed.
      await retryCache(() => this.cache.set(stateKey, STATE_DEAD, retentionTtl));
      return { status: 'dropped', attempts };
    }
    // Release the claim so the source's next redelivery can retry the work.
    await retryCache(() => this.cache.delete(stateKey));
    throw error;
  }

  /** Adds one to the failure count, and returns it. `undefined` when the cache could not be read or written. */
  private async recordFailure(key: string, ttl: Duration): Promise<number | undefined> {
    const attemptsKey = this.attemptsKey(key);
    const stored = await retryCache(() => this.cache.get(attemptsKey));
    if (!stored.ok) return undefined;
    const current = Number(stored.value ?? '0');
    const next = Number.isFinite(current) ? current + 1 : 1;
    const written = await retryCache(() => this.cache.set(attemptsKey, String(next), ttl));
    return written.ok ? next : undefined;
  }

  private stateKey(key: string): string {
    return `idempotency:${key}`;
  }

  private attemptsKey(key: string): string {
    return `idempotency:${key}:attempts`;
  }
}
