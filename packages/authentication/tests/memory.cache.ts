import { CacheProvider } from '@maroonedsoftware/cache';
import { DateTime, Duration } from 'luxon';

const turn = () => new Promise<void>(resolve => queueMicrotask(resolve));

/**
 * An in-memory `CacheProvider` that behaves as the Redis one does: entries expire,
 * `update` never creates, and every call yields to the event loop first, so
 * concurrent callers interleave between any two operations. Each operation is atomic.
 */
export class MemoryCache extends CacheProvider {
  private readonly entries = new Map<string, { value: string; expiresAt?: DateTime }>();
  private readonly sets = new Map<string, Set<string>>();

  private live(key: string) {
    const entry = this.entries.get(key);
    if (entry?.expiresAt && entry.expiresAt <= DateTime.utc()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  private write(key: string, value: string, ttl?: Duration) {
    this.entries.set(key, { value, ...(ttl ? { expiresAt: DateTime.utc().plus(ttl) } : {}) });
  }

  async get(key: string) {
    await turn();
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, ttl: Duration) {
    await turn();
    this.write(key, value, ttl);
  }

  async add(key: string, value: string, options?: { ttl?: Duration }) {
    await turn();
    if (this.live(key)) return false;
    this.write(key, value, options?.ttl);
    return true;
  }

  async update(key: string, value: string, ttl?: Duration) {
    await turn();
    const entry = this.live(key);
    if (!entry) return;
    if (ttl) this.write(key, value, ttl);
    else entry.value = value;
  }

  async delete(key: string) {
    await turn();
    const entry = this.live(key);
    this.entries.delete(key);
    return entry ? key : null;
  }

  async take(key: string) {
    await turn();
    const entry = this.live(key);
    this.entries.delete(key);
    return entry?.value ?? null;
  }

  async setAdd(key: string, member: string) {
    await turn();
    const members = this.sets.get(key) ?? new Set<string>();
    this.sets.set(key, members);
    if (members.has(member)) return false;
    members.add(member);
    return true;
  }

  async setRemove(key: string, member: string) {
    await turn();
    return this.sets.get(key)?.delete(member) ?? false;
  }

  async setMembers(key: string) {
    await turn();
    return [...(this.sets.get(key) ?? [])];
  }
}
