import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Duration } from 'luxon';
import { CacheProvider } from '../src/cache.provider.js';
import { CacheIdempotencyStore } from '../src/idempotency.store.js';

/**
 * In-memory {@link CacheProvider} with real set-if-absent (`add`) semantics so the store's
 * claim/release lifecycle is exercised for real. TTLs are ignored (not relevant to the logic
 * under test).
 */
class FakeCacheProvider extends CacheProvider {
  private readonly store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async add(key: string, value: string): Promise<boolean> {
    if (this.store.has(key)) return false;
    this.store.set(key, value);
    return true;
  }

  async update(key: string, value: string): Promise<void> {
    if (this.store.has(key)) this.store.set(key, value);
  }

  async delete(key: string): Promise<string | null> {
    return this.store.delete(key) ? key : null;
  }

  // The idempotency store never touches sets.
  async setAdd(): Promise<boolean> {
    throw new Error('not used');
  }

  async setRemove(): Promise<boolean> {
    throw new Error('not used');
  }

  async setMembers(): Promise<string[]> {
    throw new Error('not used');
  }

  async take(key: string): Promise<string | null> {
    const value = this.store.get(key) ?? null;
    this.store.delete(key);
    return value;
  }
}

let cache: FakeCacheProvider;
let store: CacheIdempotencyStore;

beforeEach(() => {
  cache = new FakeCacheProvider();
  store = new CacheIdempotencyStore(cache);
});

describe('deduplicate', () => {
  it('runs work and returns processed on first delivery', async () => {
    const work = vi.fn().mockResolvedValue('done');

    const outcome = await store.deduplicate('evt-1', work);

    expect(outcome).toEqual({ status: 'processed', result: 'done' });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('skips work and returns duplicate on a completed key', async () => {
    const work = vi.fn().mockResolvedValue('done');
    await store.deduplicate('evt-1', work);

    const second = vi.fn().mockResolvedValue('again');
    const outcome = await store.deduplicate('evt-1', second);

    expect(outcome).toEqual({ status: 'duplicate' });
    expect(second).not.toHaveBeenCalled();
  });

  it('returns duplicate for a concurrent delivery while the first is still in-flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const slow = vi.fn().mockImplementation(async () => {
      await gate;
      return 'slow';
    });

    const first = store.deduplicate('evt-1', slow);
    // Second delivery arrives before the first resolves — the claim is held.
    const concurrentWork = vi.fn().mockResolvedValue('concurrent');
    const second = await store.deduplicate('evt-1', concurrentWork);

    expect(second).toEqual({ status: 'duplicate' });
    expect(concurrentWork).not.toHaveBeenCalled();

    release();
    await expect(first).resolves.toEqual({ status: 'processed', result: 'slow' });
  });

  it('releases the claim and rethrows when work fails, allowing a later redelivery to retry', async () => {
    const failing = vi.fn().mockRejectedValue(new Error('boom'));

    await expect(store.deduplicate('evt-1', failing)).rejects.toThrow('boom');

    // A subsequent redelivery is NOT treated as a duplicate — the claim was released.
    const retry = vi.fn().mockResolvedValue('recovered');
    const outcome = await store.deduplicate('evt-1', retry);

    expect(outcome).toEqual({ status: 'processed', result: 'recovered' });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('dead-letters a poison event after maxAttempts and drops future redeliveries', async () => {
    const failing = vi.fn().mockRejectedValue(new Error('boom'));

    // First two attempts release + rethrow.
    await expect(store.deduplicate('evt-1', failing, { maxAttempts: 3 })).rejects.toThrow('boom');
    await expect(store.deduplicate('evt-1', failing, { maxAttempts: 3 })).rejects.toThrow('boom');
    // Third attempt hits the cap: swallowed and dead-lettered.
    const third = await store.deduplicate('evt-1', failing, { maxAttempts: 3 });
    expect(third).toEqual({ status: 'dropped', attempts: 3 });
    expect(failing).toHaveBeenCalledTimes(3);

    // Any later redelivery is dropped without running work again.
    const later = vi.fn().mockResolvedValue('nope');
    const outcome = await store.deduplicate('evt-1', later);
    expect(outcome).toEqual({ status: 'duplicate' });
    expect(later).not.toHaveBeenCalled();
  });

  it('resets the attempt counter after an eventual success', async () => {
    const flaky = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('ok');

    await expect(store.deduplicate('evt-1', flaky, { maxAttempts: 5 })).rejects.toThrow('boom');
    const outcome = await store.deduplicate('evt-1', flaky, { maxAttempts: 5 });
    expect(outcome).toEqual({ status: 'processed', result: 'ok' });

    // The attempts counter is cleared, so it does not carry over to an unrelated future failure.
    const attempts = await cache.get('idempotency:evt-1:attempts');
    expect(attempts).toBeNull();
  });

  describe('when the cache fails around the work', () => {
    const redisDown = new Error('redis down');
    const STATE = 'idempotency:evt-1';
    const ATTEMPTS = 'idempotency:evt-1:attempts';

    /** Fail matching calls to one cache method, at most `times` times. Returns how many failed. */
    const failCalls = (method: 'get' | 'set' | 'delete', matches: (key: string, value?: string) => boolean, times = Infinity) => {
      const original = cache[method].bind(cache) as (...args: string[]) => Promise<never>;
      let failed = 0;
      vi.spyOn(cache, method).mockImplementation((async (...args: string[]) => {
        if (failed < times && matches(args[0]!, args[1])) {
          failed++;
          throw redisDown;
        }
        return await original(...args);
      }) as never);
      return () => failed;
    };

    it.each([1, 2])('records completion despite %i failed writes', async times => {
      const failed = failCalls('set', (_key, value) => value === 'completed', times);
      const work = vi.fn().mockResolvedValue('paid');

      expect(await store.deduplicate('evt-1', work)).toEqual({ status: 'processed', result: 'paid' });
      expect(failed()).toBe(times);
      expect(await store.deduplicate('evt-1', work)).toEqual({ status: 'duplicate' });
      expect(work).toHaveBeenCalledTimes(1);
    });

    it.each([1, 5])('reports success and keeps the claim when completion cannot be recorded (maxAttempts %i)', async maxAttempts => {
      failCalls('set', () => true);
      const work = vi.fn().mockResolvedValue('paid');

      expect(await store.deduplicate('evt-1', work, { maxAttempts })).toEqual({ status: 'processed', result: 'paid', recordError: redisDown });
      expect(await store.deduplicate('evt-1', work, { maxAttempts })).toEqual({ status: 'duplicate' });
      expect(work).toHaveBeenCalledTimes(1);
      expect(await cache.get(ATTEMPTS)).toBeNull();
    });

    it('does not undo a recorded completion when the attempt counter cannot be cleared', async () => {
      failCalls('delete', key => key === ATTEMPTS);
      const work = vi.fn().mockResolvedValue('paid');

      expect(await store.deduplicate('evt-1', work)).toEqual({ status: 'processed', result: 'paid' });
      expect(await store.deduplicate('evt-1', work)).toEqual({ status: 'duplicate' });
      expect(work).toHaveBeenCalledTimes(1);
    });

    it.each(['get', 'set'] as const)('rethrows the work error and releases the claim when the counter %s fails', async method => {
      failCalls(method, key => key === ATTEMPTS);

      await expect(store.deduplicate('evt-1', vi.fn().mockRejectedValue(new Error('boom')))).rejects.toThrow('boom');
      expect(await store.deduplicate('evt-1', vi.fn().mockResolvedValue('ok'))).toMatchObject({ status: 'processed' });
    });

    it.each([
      ['get', 'boom'],
      ['delete', 'boom'],
    ] as const)('rethrows the work error when the claim cannot be released (%s)', async (method, message) => {
      failCalls(method, key => key === STATE);
      await expect(store.deduplicate('evt-1', vi.fn().mockRejectedValue(new Error(message)))).rejects.toThrow(message);
    });

    it('retries releasing the claim, so the next redelivery is not mistaken for a duplicate', async () => {
      failCalls('delete', key => key === STATE, 2);
      await expect(store.deduplicate('evt-1', vi.fn().mockRejectedValue(new Error('boom')))).rejects.toThrow('boom');
      expect(await store.deduplicate('evt-1', vi.fn().mockResolvedValue('ok'))).toMatchObject({ status: 'processed' });
    });

    it('throws without running the work when the claim itself fails', async () => {
      vi.spyOn(cache, 'add').mockRejectedValueOnce(redisDown);
      const work = vi.fn();
      await expect(store.deduplicate('evt-1', work)).rejects.toThrow('redis down');
      expect(work).not.toHaveBeenCalled();
    });
  });

  describe('when a run outlives its claim', () => {
    /** Starts a run, expires its claim, and returns how to fail it later. */
    const outlive = async (maxAttempts: number) => {
      let fail!: (error: Error) => void;
      const slow = store.deduplicate('evt-1', () => new Promise<never>((_resolve, reject) => (fail = reject)), { maxAttempts });
      slow.catch(() => undefined);
      await vi.waitFor(() => expect(fail).toBeDefined());
      await cache.delete('idempotency:evt-1');
      return { slow, fail };
    };

    it.each([1, 5])('leaves a completion recorded by a later delivery in place (maxAttempts %i)', async maxAttempts => {
      const { slow, fail } = await outlive(maxAttempts);
      const work = vi.fn().mockResolvedValue('paid');
      expect(await store.deduplicate('evt-1', work)).toMatchObject({ status: 'processed' });

      fail(new Error('late'));

      await expect(slow).rejects.toThrow('late');
      expect(await store.deduplicate('evt-1', work)).toEqual({ status: 'duplicate' });
      expect(work).toHaveBeenCalledTimes(1);
    });

    it('does not release the claim a later delivery is still running under', async () => {
      const { slow, fail } = await outlive(5);
      let finish!: () => void;
      const second = store.deduplicate('evt-1', () => new Promise<void>(resolve => (finish = resolve)));
      await vi.waitFor(() => expect(finish).toBeDefined());

      fail(new Error('late'));
      await expect(slow).rejects.toThrow('late');

      const third = vi.fn();
      expect(await store.deduplicate('evt-1', third)).toEqual({ status: 'duplicate' });
      expect(third).not.toHaveBeenCalled();
      finish();
      expect(await second).toMatchObject({ status: 'processed' });
    });
  });

  it('namespaces state keys under idempotency:', async () => {
    await store.deduplicate('slack:event:Ev123', vi.fn().mockResolvedValue(undefined), {
      retentionTtl: Duration.fromObject({ hours: 1 }),
    });

    expect(await cache.get('idempotency:slack:event:Ev123')).toBe('completed');
  });
});
