import { EncryptionProvider } from '@maroonedsoftware/encryption';
import type { PolicyService } from '@maroonedsoftware/policies';
import { Duration } from 'luxon';
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { AuthenticationAuditEvent } from '../../src/audit/audit.event.js';
import { AuditRecorder } from '../../src/audit/audit.recorder.js';
import type { AuditSink } from '../../src/audit/audit.sink.js';
import type { AuthenticatorFactor, AuthenticatorFactorRepository } from '../../src/factors/authenticator/authenticator.factor.repository.js';
import { AuthenticatorFactorService, AuthenticatorFactorServiceOptions } from '../../src/factors/authenticator/authenticator.factor.service.js';
import type { EmailFactorRepository } from '../../src/factors/email/email.factor.repository.js';
import { EmailFactorService, EmailFactorServiceOptions } from '../../src/factors/email/email.factor.service.js';
import type { PhoneFactorRepository } from '../../src/factors/phone/phone.factor.repository.js';
import { PhoneFactorService, PhoneFactorServiceOptions } from '../../src/factors/phone/phone.factor.service.js';
import { OtpProvider } from '../../src/providers/otp.provider.js';
import { MemoryCache } from '../memory.cache.js';

/** Limits on guessing one-time codes, with the real OTP provider and a cache that expires. */

const otp = new OtpProvider();
const policy = { check: async () => ({ allowed: true }) } as unknown as PolicyService;

/** A code that is not `code`, different for each `n`. */
const wrong = (code: string, n = 0) => String((Number(code) + 1 + n) % 1_000_000).padStart(6, '0');

/** The status each promise was refused with, or `ok`. */
const statuses = async (attempts: Promise<unknown>[]) =>
  (await Promise.allSettled(attempts)).map(result => (result.status === 'fulfilled' ? 'ok' : (result.reason as { statusCode: number }).statusCode));

const inSequence = async (count: number, attempt: (n: number) => Promise<unknown>) => {
  const seen: (string | number)[] = [];
  for (let n = 0; n < count; n++) seen.push(...(await statuses([attempt(n)])));
  return seen;
};

const makeRepository = () => {
  const factors: { id: string; actorId: string; active: boolean; value: string }[] = [];
  return {
    factors,
    createFactor: async (actorId: string, value: string) => {
      const factor = { id: `factor-${factors.length + 1}`, actorId, active: true, value };
      factors.push(factor);
      return factor;
    },
    getFactor: async (actorId: string, id: string) => factors.find(factor => factor.actorId === actorId && factor.id === id),
    findFactor: async (value: string) => factors.find(factor => factor.value === value),
    isDomainInviteOnly: async () => false,
  };
};

let cache: MemoryCache;
let events: AuthenticationAuditEvent[];
let repository: ReturnType<typeof makeRepository>;
let validate: MockInstance<OtpProvider['validate']>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:04:00Z') });
  cache = new MemoryCache();
  events = [];
  repository = makeRepository();
  validate = vi.spyOn(otp, 'validate');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const advance = (duration: Duration) => vi.setSystemTime(Date.now() + duration.as('milliseconds'));
const recorder = () => new AuditRecorder({ record: (event: AuthenticationAuditEvent) => void events.push(event) } as unknown as AuditSink);

const makeEmail = () =>
  new EmailFactorService(new EmailFactorServiceOptions(), repository as unknown as EmailFactorRepository, otp, cache, policy, recorder());
const makePhone = () =>
  new PhoneFactorService(new PhoneFactorServiceOptions(), repository as unknown as PhoneFactorRepository, otp, cache, policy, recorder());

/** Email and phone behind one shape, since they promise the same limits. */
const kinds = {
  email: () => {
    const service = makeEmail();
    return {
      first: 'victim@example.com',
      second: 'attacker@example.com',
      service,
      register: (value: string, id?: string) => service.registerEmailFactor(value, 'code', id),
      complete: (id: string, code: string) => service.createEmailFactorFromRegistration('actor-1', id, code),
      issue: (factorId: string) => service.issueEmailChallenge('actor-1', factorId, 'code'),
      verify: (id: string, code: string) => service.verifyEmailChallenge(id, code),
    };
  },
  phone: () => {
    const service = makePhone();
    return {
      first: '+12025550100',
      second: '+12025550199',
      service,
      register: (value: string, id?: string) => service.registerPhoneFactor(value, id),
      complete: (id: string, code: string) => service.createPhoneFactorFromRegistration('actor-1', id, code),
      issue: (factorId: string) => service.issuePhoneChallenge('actor-1', factorId),
      verify: (id: string, code: string) => service.verifyPhoneChallenge(id, code),
    };
  },
};

describe.each(['email', 'phone'] as const)('%s codes', kind => {
  let codes: ReturnType<(typeof kinds)['email']> | ReturnType<(typeof kinds)['phone']>;

  beforeEach(() => {
    codes = kinds[kind]();
  });

  describe('registration', () => {
    it('is destroyed by the fifth wrong code', async () => {
      const { registrationId, code } = await codes.register(codes.first);

      expect(await inSequence(5, n => codes.complete(registrationId, wrong(code, n)))).toEqual([400, 400, 400, 400, 429]);
      expect(events.at(-1)).toMatchObject({ type: `${kind}.registration.locked`, outcome: 'failure', data: { attempts: 5 } });
      await expect(codes.complete(registrationId, code)).rejects.toMatchObject({ statusCode: 404 });
      expect(repository.factors).toEqual([]);
    });

    it('checks no more than five of a parallel burst', async () => {
      const { registrationId, code } = await codes.register(codes.first);

      await statuses(Array.from({ length: 200 }, (_, n) => codes.complete(registrationId, wrong(code, n))));

      expect(validate).toHaveBeenCalledTimes(5);
      await expect(codes.complete(registrationId, code)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('still completes after a few mistakes', async () => {
      const { registrationId, code } = await codes.register(codes.first);
      await inSequence(4, n => codes.complete(registrationId, wrong(code, n)));
      await expect(codes.complete(registrationId, code)).resolves.toMatchObject({ value: codes.first });
    });

    it('limits guesses for one recipient however many codes are requested', async () => {
      const seen = await inSequence(40, async n => {
        const { registrationId, code } = await codes.register(codes.first);
        return await codes.complete(registrationId, wrong(code, n));
      });
      expect(validate).toHaveBeenCalledTimes(20);
      expect(new Set(seen.slice(20))).toEqual(new Set([429]));

      // Someone else is unaffected, and the recipient recovers.
      const other = await codes.register(codes.second);
      await expect(codes.complete(other.registrationId, other.code)).resolves.toBeDefined();
      advance(Duration.fromObject({ hours: 1, minutes: 1 }));
      const later = await codes.register(codes.first);
      await expect(codes.complete(later.registrationId, later.code)).resolves.toBeDefined();
    });

    it('sends a new code when an id is re-used for another recipient, and voids the old one', async () => {
      const original = await codes.register(codes.first, 'onboarding-1');
      const changed = await codes.register(codes.second, 'onboarding-1');

      expect(changed).toMatchObject({ registrationId: 'onboarding-1', alreadyRegistered: false });
      expect(changed.code).not.toBe(original.code);
      await expect(codes.complete('onboarding-1', original.code)).rejects.toMatchObject({ statusCode: 400 });
      await expect(codes.complete('onboarding-1', changed.code)).resolves.toMatchObject({ value: codes.second });
    });

    it('does not answer for the first recipient with the code sent to the second', async () => {
      await codes.register(codes.first, 'onboarding-1');
      const changed = await codes.register(codes.second, 'onboarding-1');

      const again = await codes.register(codes.first);

      expect(again.alreadyRegistered).toBe(false);
      expect(again.registrationId).not.toBe('onboarding-1');
      expect(again.code).not.toBe(changed.code);
    });

    it('still answers a repeat for the same recipient with the same code', async () => {
      const original = await codes.register(codes.first, 'onboarding-1');
      expect(await codes.register(codes.first, 'onboarding-1')).toMatchObject({ code: original.code, alreadyRegistered: true });
      expect(await codes.register(codes.first)).toMatchObject({ code: original.code, alreadyRegistered: true });
    });
  });

  describe('sign-in', () => {
    let factorId: string;

    beforeEach(async () => {
      factorId = (await repository.createFactor('actor-1', codes.first)).id;
    });

    it('checks no more than five of a parallel burst, then voids the code', async () => {
      const { challengeId, code } = await codes.issue(factorId);

      const seen = await statuses(Array.from({ length: 200 }, (_, n) => codes.verify(challengeId, wrong(code, n))));

      expect(validate).toHaveBeenCalledTimes(5);
      expect(seen.filter(status => status === 400)).toHaveLength(4);
      expect(events.filter(event => event.type === `${kind}.challenge.locked`)).toHaveLength(1);
      await expect(codes.verify(challengeId, code)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('limits guesses at one factor however many codes are requested', async () => {
      await inSequence(40, async n => {
        const { challengeId, code } = await codes.issue(factorId);
        return await codes.verify(challengeId, wrong(code, n));
      });
      expect(validate).toHaveBeenCalledTimes(20);
      expect(events.at(-1)).toMatchObject({ type: `${kind}.challenge.failed`, data: { reason: 'rate_limited' } });

      const blocked = await codes.issue(factorId);
      await expect(codes.verify(blocked.challengeId, blocked.code)).rejects.toMatchObject({ statusCode: 429 });
      advance(Duration.fromObject({ hours: 1, minutes: 1 }));
      const { challengeId, code } = await codes.issue(factorId);
      await expect(codes.verify(challengeId, code)).resolves.toMatchObject({ id: factorId });
    });

    it('does not count successful sign-ins', async () => {
      const seen = await inSequence(30, async () => {
        const { challengeId, code } = await codes.issue(factorId);
        return await codes.verify(challengeId, code);
      });
      expect(new Set(seen)).toEqual(new Set(['ok']));
    });

    it('accepts only the code that was sent, for its whole life', async () => {
      const createSecret = vi.spyOn(otp, 'createSecret');
      const { challengeId, code, issuedAt } = await codes.issue(factorId);
      const secret = createSecret.mock.results[0]?.value as string;
      const at = (minutes: number) =>
        otp.generate(secret, { type: 'totp', periodSeconds: 600, tokenLength: 6, timestamp: issuedAt.plus({ minutes }) });
      expect(at(0)).toBe(code);

      for (const neighbour of [at(-10), at(10)]) {
        await expect(codes.verify(challengeId, neighbour)).rejects.toMatchObject({ statusCode: 400 });
      }
      // Issued four minutes into a ten-minute step, so this is past the step's end.
      advance(Duration.fromObject({ minutes: 9, seconds: 30 }));
      await expect(codes.verify(challengeId, code)).resolves.toMatchObject({ id: factorId });
    });
  });
});

describe('email magic links', () => {
  it('keep working while codes for the same factor are refused', async () => {
    const email = makeEmail();
    const factor = await repository.createFactor('actor-1', 'user@example.com');
    await inSequence(25, async n => {
      const { challengeId, code } = await email.issueEmailChallenge('actor-1', factor.id, 'code');
      return await email.verifyEmailChallenge(challengeId, wrong(code, n));
    });

    const link = await email.issueEmailChallenge('actor-1', factor.id, 'magiclink');
    await expect(email.verifyEmailChallenge(link.challengeId, link.code)).resolves.toMatchObject({ id: factor.id });
  });

  it('are not answered with a pending code', async () => {
    const email = makeEmail();
    const { code } = await email.registerEmailFactor('user@example.com', 'code');
    const link = await email.registerEmailFactor('user@example.com', 'magiclink');
    expect(link.alreadyRegistered).toBe(false);
    expect(link.code).not.toBe(code);
    expect(link.code.length).toBeGreaterThan(40);
  });
});

describe('authenticator codes', () => {
  const encryption = new EncryptionProvider(crypto.randomBytes(32));
  const secret = otp.createSecret();
  let factor: AuthenticatorFactor;
  let service: AuthenticatorFactorService;
  let created: Record<string, unknown> | undefined;

  const build = (overrides: Partial<AuthenticatorFactor>) => {
    factor = {
      id: 'factor-1',
      actorId: 'actor-1',
      active: true,
      type: 'totp',
      algorithm: 'sha1',
      tokenLength: 6,
      periodSeconds: 30,
      secretHash: encryption.encrypt(secret),
      ...overrides,
    };
    const store = {
      // A copy, as a database read is.
      getFactor: async () => ({ ...factor }),
      createFactor: async (actorId: string, value: Record<string, unknown>) => {
        created = value;
        return { id: 'factor-1', actorId, active: true, ...value };
      },
      updateFactorCounter: async (_actorId: string, _factorId: string, counter: number) => {
        await cache.get('elsewhere');
        factor.counter = counter;
      },
    } as unknown as AuthenticatorFactorRepository;
    service = new AuthenticatorFactorService(new AuthenticatorFactorServiceOptions('ServerKit'), otp, store, encryption, cache);
  };
  const submit = (code: string) => service.validateFactor('actor-1', 'factor-1', code);

  it('checks no more than five of a parallel burst', async () => {
    build({});
    const check = vi.spyOn(otp, 'validateWithCounter');
    const code = otp.generate(secret, { type: 'totp', periodSeconds: 30, tokenLength: 6 });

    const seen = await statuses(Array.from({ length: 200 }, (_, n) => submit(wrong(code, n))));

    expect(check).toHaveBeenCalledTimes(5);
    expect(seen.filter(status => status === 401)).toHaveLength(5);
    await expect(submit(code)).rejects.toMatchObject({ statusCode: 429 });
  });

  it('accepts an hotp code once, in sequence or in parallel', async () => {
    build({ type: 'hotp', counter: 7 });
    const code = otp.generate(secret, { type: 'hotp', counter: 7 });
    expect(await inSequence(4, () => submit(code))).toEqual(['ok', 401, 401, 401]);
    // The next code still works, so refusing the old one has not lost the user's place.
    await expect(submit(otp.generate(secret, { type: 'hotp', counter: 8 }))).resolves.toBeDefined();

    cache = new MemoryCache();
    build({ type: 'hotp', counter: 20 });
    const parallel = otp.generate(secret, { type: 'hotp', counter: 20 });
    expect((await statuses([submit(parallel), submit(parallel), submit(parallel)])).filter(status => status === 'ok')).toHaveLength(1);
  });

  it('does not accept the hotp code used to enrol', async () => {
    build({});
    const options = { type: 'hotp' as const, algorithm: 'sha1' as const, counter: 3, tokenLength: 6 };
    const setup = await service.registerAuthenticatorFactor('actor-1', undefined, options);
    await service.createAuthenticatorFactorFromRegistration('actor-1', setup.registrationId, otp.generate(setup.secret, options));
    expect(created).toMatchObject({ type: 'hotp', counter: 4 });
  });
});
