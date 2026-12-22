// Internal: not re-exported from the barrel.
import type { CacheProvider } from '@maroonedsoftware/cache';
import type { Duration } from 'luxon';

/** A number of attempts allowed under one key, each remembered for `window`. */
export interface AttemptLimit {
  key: string;
  max: number;
  window: Duration;
}

const slotKey = (key: string, slot: number) => `${key}_${slot}`;

/**
 * Reserve one attempt **before** checking a guess. Each attempt occupies a slot
 * claimed with the cache's set-if-absent, so however many guesses arrive at once,
 * at most `max` of them hold a slot and get checked. A counter read before the
 * check and written after it lets a parallel burst through.
 *
 * @returns The slot, `1..max`, or `undefined` when none is free. A slot equal to
 *   `max` means this is the last attempt allowed.
 */
export const claimAttempt = async (cache: CacheProvider, { key, max, window }: AttemptLimit): Promise<number | undefined> => {
  for (let slot = 1; slot <= max; slot++) {
    if (await cache.add(slotKey(key, slot), '1', { ttl: window })) return slot;
  }
  return undefined;
};

/** Give back a slot whose attempt turned out not to be a failed guess. */
export const releaseAttempt = async (cache: CacheProvider, { key }: AttemptLimit, slot: number): Promise<void> => {
  await cache.delete(slotKey(key, slot));
};

/** Forget the attempts under a key, given a slot the caller holds. */
export const clearAttempts = async (cache: CacheProvider, { key, max }: AttemptLimit, held: number): Promise<void> => {
  for (let slot = 1; slot <= max; slot++) {
    const deleted = await cache.delete(slotKey(key, slot));
    // Slots fill from the bottom, so a gap above the held one is the end of them.
    if (deleted === null && slot >= held) return;
  }
};

/** What {@link checkGuess} concluded. `attempts` is how many guesses the challenge has now had. */
export type GuessResult =
  | { outcome: 'accepted' }
  | { outcome: 'rejected'; error: unknown }
  /** The challenge has no attempts left: this guess was its last, or (without `attempts`) came after it. */
  | { outcome: 'locked'; attempts?: number }
  /** The recipient has had too many wrong guesses across challenges. The guess was not checked. */
  | { outcome: 'rate_limited' };

/**
 * Check a guess at a one-time code under two limits: one on this challenge, and
 * one across every challenge for the same recipient, without which asking for a
 * new code would buy a fresh set of guesses.
 *
 * @param check - Throws when the guess is wrong.
 */
export const checkGuess = async (
  cache: CacheProvider,
  limits: { challenge: AttemptLimit; recipient?: AttemptLimit },
  check: () => void,
): Promise<GuessResult> => {
  const { challenge, recipient } = limits;

  const slot = await claimAttempt(cache, challenge);
  if (slot === undefined) return { outcome: 'locked' };

  const recipientSlot = recipient && (await claimAttempt(cache, recipient));
  if (recipient && recipientSlot === undefined) {
    await releaseAttempt(cache, challenge, slot);
    return { outcome: 'rate_limited' };
  }

  try {
    check();
  } catch (error) {
    return slot >= challenge.max ? { outcome: 'locked', attempts: slot } : { outcome: 'rejected', error };
  }

  await releaseAttempt(cache, challenge, slot);
  if (recipient && recipientSlot !== undefined) await releaseAttempt(cache, recipient, recipientSlot);
  return { outcome: 'accepted' };
};
