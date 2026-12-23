import { describe, it, expect, vi } from 'vitest';
import { AppConfigBuilder } from '../../src/app.config.builder.js';
import { AppConfigStore } from '../../src/options/app.config.store.js';
import { AppConfigKeyedResolver } from '../../src/resolvers/app.config.resolver.keyed.js';
import { AppConfigSourceEnv } from '../../src/sources/app.config.source.env.js';
import { stubSource } from '../source.stub.js';

/**
 * Builds a store backed by a single source whose `load` behavior can be swapped,
 * so tests can drive what the next `reload()` produces.
 */
function mutableBuilder<T extends Record<string, unknown>>(initial: T) {
  let behavior: () => Promise<Record<string, unknown>> = () => Promise.resolve(initial);
  const builder = new AppConfigBuilder().addSource(stubSource({ load: () => behavior(), watch: () => () => {} }));
  return {
    builder,
    set(next: () => Promise<Record<string, unknown>>) {
      behavior = next;
    },
  };
}

describe('AppConfigStore', () => {
  it('serves the initial config', async () => {
    const { builder } = mutableBuilder({ a: 1 });
    const store = await builder.buildStore();
    expect(store.current.get('a')).toBe(1);
  });

  it('swaps current and notifies subscribers on a successful reload', async () => {
    const { builder, set } = mutableBuilder({ a: 1 });
    const store = await builder.buildStore();
    const listener = vi.fn();
    store.subscribe(listener);

    set(() => Promise.resolve({ a: 2 }));
    await store.reload();

    expect(store.current.get('a')).toBe(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]![0]!.get('a')).toBe(2);
  });

  it('keeps last-good config and rejects when the rebuild fails', async () => {
    const { builder, set } = mutableBuilder({ a: 1 });
    const store = await builder.buildStore();
    const listener = vi.fn();
    store.subscribe(listener);

    set(() => Promise.reject(new Error('boom')));
    await expect(store.reload()).rejects.toThrow('boom');

    expect(store.current.get('a')).toBe(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it('toLiveConfig returns a view that reflects reloads', async () => {
    const { builder, set } = mutableBuilder({ a: 1, mode: 'x' });
    const store = await builder.buildStore();
    const live = store.toLiveConfig();

    expect(live.get('a')).toBe(1);
    expect(live.get('mode')).toBe('x');

    set(() => Promise.resolve({ a: 2, mode: 'y' }));
    await store.reload();

    // Same live instance, new values — no re-resolution needed.
    expect(live.get('a')).toBe(2);
    expect(live.get('mode')).toBe('y');
  });

  it('isolates a throwing listener: still notifies the rest and reload resolves with the new config live', async () => {
    const { builder, set } = mutableBuilder({ a: 1 });
    const store = await builder.buildStore();

    const throwing = vi.fn(() => {
      throw new Error('listener boom');
    });
    const other = vi.fn();
    store.subscribe(throwing);
    store.subscribe(other);

    set(() => Promise.resolve({ a: 2 }));
    // A throwing listener must not reject the reload — the swapped-in config is already live.
    await expect(store.reload()).resolves.toBeUndefined();

    expect(throwing).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    expect(store.current.get('a')).toBe(2);
  });

  it('stops notifying after unsubscribe', async () => {
    const { builder, set } = mutableBuilder({ a: 1 });
    const store = await builder.buildStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    off();

    set(() => Promise.resolve({ a: 2 }));
    await store.reload();

    expect(listener).not.toHaveBeenCalled();
  });
});

/** A source whose `watch` fires on demand, with a controllable value. */
function watchableSource(initial: Record<string, unknown>) {
  let value = initial;
  let trigger: (() => void) | undefined;
  const load = vi.fn(() => Promise.resolve(value));
  const dispose = vi.fn();
  return {
    source: stubSource({
      load,
      watch(onChange: () => void) {
        trigger = onChange;
        return dispose;
      },
    }),
    load,
    dispose,
    set(next: Record<string, unknown>) {
      value = next;
    },
    signal() {
      trigger?.();
    },
  };
}

describe('AppConfigStore watch capability', () => {
  it('reloads when a watchable source signals a change', async () => {
    const watched = watchableSource({ a: 1 });
    const store = await new AppConfigBuilder().addSource(watched.source).buildStore();
    expect(store.current.get('a')).toBe(1);

    watched.set({ a: 2 });
    watched.signal();

    await vi.waitFor(() => expect(store.current.get('a')).toBe(2));
  });

  it('reloads only the source that signalled', async () => {
    const watched = watchableSource({ a: 1 });
    const staticLoad = vi.fn(() => Promise.resolve({ b: 1 }));
    const store = await new AppConfigBuilder()
      .addSource(watched.source)
      .addSource(stubSource({ load: staticLoad, watch: () => () => {} }))
      .buildStore();

    expect(staticLoad).toHaveBeenCalledTimes(1); // initial build
    watched.set({ a: 2 });
    watched.signal();

    await vi.waitFor(() => expect(store.current.get('a')).toBe(2));
    expect(store.current.get('b')).toBe(1);
    expect(staticLoad).toHaveBeenCalledTimes(1); // not re-loaded by the other source's signal
  });

  /** A resolver for `${v:…}` tokens that waits for `gate` before it answers. */
  const gatedResolver = (gate: () => Promise<unknown>) => new AppConfigKeyedResolver(stubSource({ get: gate }), /\$\{v:([^}]+)\}/g);

  it('keeps both updates when two sources change at once', async () => {
    const first = watchableSource({ a: 1, secret: '${v:x}' });
    const second = watchableSource({ b: 1 });
    let release = () => {};
    let gate: Promise<unknown> = Promise.resolve('s');
    const store = await new AppConfigBuilder()
      .addSource(first.source)
      .addSource(second.source)
      .addResolver(gatedResolver(() => gate))
      .buildStore();

    // The first reload is held up resolving its secret while the second source changes.
    gate = new Promise(resolve => (release = () => resolve('s')));
    first.set({ a: 2, secret: '${v:x}' });
    first.signal();
    await vi.waitFor(() => expect(first.load).toHaveBeenCalledTimes(2));
    second.set({ b: 2 });
    second.signal();
    release();

    await vi.waitFor(() => expect(store.current.toObject()).toEqual({ a: 2, b: 2, secret: 's' }));
  });

  it('still reloads after an earlier reload failed', async () => {
    const watched = watchableSource({ a: 1 });
    const store = await new AppConfigBuilder().addSource(watched.source).buildStore();

    watched.load.mockRejectedValueOnce(new Error('boom'));
    const failed = store.reload();
    watched.set({ a: 2 });
    const succeeded = store.reload();

    await expect(failed).rejects.toThrow('boom');
    await succeeded;
    expect(store.current.get('a')).toBe(2);
  });

  it('folds a burst of signals into the reload that is waiting, but not into the one running', async () => {
    const watched = watchableSource({ a: 1 });
    const store = await new AppConfigBuilder().addSource(watched.source).buildStore();

    watched.signal();
    watched.signal();
    watched.signal();
    await vi.waitFor(() => expect(watched.load).toHaveBeenCalledTimes(2));

    // That load has already read its value, so this change needs another one.
    watched.set({ a: 2 });
    watched.signal();

    await vi.waitFor(() => expect(store.current.get('a')).toBe(2));
    expect(watched.load).toHaveBeenCalledTimes(3);
  });

  it('drops a waiting watch-triggered reload on dispose', async () => {
    const watched = watchableSource({ a: 1 });
    const store = await new AppConfigBuilder().addSource(watched.source).buildStore();

    watched.signal();
    store.dispose();
    await store.reload(); // queued behind the dropped one

    expect(watched.load).toHaveBeenCalledTimes(2); // the initial build and the explicit reload
  });

  it('resolves references again when another source changes what they point at', async () => {
    const watched = watchableSource({ net: { host: 'old' } });
    const store = await new AppConfigBuilder()
      .addSource(stubSource({ load: async () => ({ svc: { url: 'http://${ref:net.host}/' } }) }))
      .addSource(watched.source)
      .resolveReferences()
      .buildStore();
    expect(store.current.toObject()).toMatchObject({ svc: { url: 'http://old/' } });

    watched.set({ net: { host: 'new' } });
    watched.signal();

    await vi.waitFor(() => expect(store.current.toObject()).toMatchObject({ svc: { url: 'http://new/' } }));
  });

  it('picks up a rotated secret referenced from a captured environment', async () => {
    let secret = 'v1';
    const store = await new AppConfigBuilder()
      .addSource(new AppConfigSourceEnv({ groupSeparator: '__', environment: { DB__password: '${v:db}' } }))
      .addResolver(gatedResolver(async () => secret))
      .buildStore();
    expect(store.current.toObject()).toEqual({ DB: { password: 'v1' } });

    secret = 'v2';
    await store.reload();

    expect(store.current.toObject()).toEqual({ DB: { password: 'v2' } });
  });

  it('stops watching and releases the watcher on dispose', async () => {
    const watched = watchableSource({ a: 1 });
    const store = await new AppConfigBuilder().addSource(watched.source).buildStore();

    store.dispose();

    expect(watched.dispose).toHaveBeenCalledTimes(1);
  });
});
