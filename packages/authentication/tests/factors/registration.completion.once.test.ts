import type { EncryptionProvider } from '@maroonedsoftware/encryption';
import type { PolicyService } from '@maroonedsoftware/policies';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatorFactorRepository } from '../../src/factors/authenticator/authenticator.factor.repository.js';
import { AuthenticatorFactorService, AuthenticatorFactorServiceOptions } from '../../src/factors/authenticator/authenticator.factor.service.js';
import type { EmailFactorRepository } from '../../src/factors/email/email.factor.repository.js';
import { EmailFactorService, EmailFactorServiceOptions } from '../../src/factors/email/email.factor.service.js';
import type { PhoneFactorRepository } from '../../src/factors/phone/phone.factor.repository.js';
import { PhoneFactorService, PhoneFactorServiceOptions } from '../../src/factors/phone/phone.factor.service.js';
import { OtpProvider } from '../../src/providers/otp.provider.js';
import { MemoryCache } from '../memory.cache.js';

/** One registration creates at most one factor, however many completions run at once. */

const otp = new OtpProvider();
const policy = { check: async () => ({ allowed: true }) } as unknown as PolicyService;
const encryption = { encrypt: (value: string) => value, decrypt: (value: string) => value } as unknown as EncryptionProvider;

type Complete = () => Promise<unknown>;

let cache: MemoryCache;
let createFactor: ReturnType<typeof vi.fn>;

beforeEach(() => {
  cache = new MemoryCache();
  createFactor = vi.fn(async () => ({ id: `factor-${createFactor.mock.calls.length}` }));
});

const repository = () => ({ createFactor, findFactor: async () => undefined, isDomainInviteOnly: async () => false });

/** Start a registration and return a function that completes it with the right code. */
const start = {
  email: async (): Promise<Complete> => {
    const service = new EmailFactorService(new EmailFactorServiceOptions(), repository() as unknown as EmailFactorRepository, otp, cache, policy);
    const { registrationId, code } = await service.registerEmailFactor('user@example.com', 'code');
    return () => service.createEmailFactorFromRegistration('actor-1', registrationId, code);
  },
  phone: async (): Promise<Complete> => {
    const service = new PhoneFactorService(new PhoneFactorServiceOptions(), repository() as unknown as PhoneFactorRepository, otp, cache, policy);
    const { registrationId, code } = await service.registerPhoneFactor('+12025550100');
    return () => service.createPhoneFactorFromRegistration('actor-1', registrationId, code);
  },
  authenticator: async (): Promise<Complete> => {
    const service = new AuthenticatorFactorService(
      new AuthenticatorFactorServiceOptions('Example'),
      otp,
      repository() as unknown as AuthenticatorFactorRepository,
      encryption,
      cache,
    );
    const { registrationId, secret } = await service.registerAuthenticatorFactor('actor-1');
    const code = otp.generate(secret, { type: 'totp', periodSeconds: 30, tokenLength: 6 });
    return () => service.createAuthenticatorFactorFromRegistration('actor-1', registrationId, code);
  },
};

describe.each(['email', 'phone', 'authenticator'] as const)('%s registration', kind => {
  it('creates one factor from concurrent completions and refuses the rest', async () => {
    const complete = await start[kind]();

    const results = await Promise.allSettled(Array.from({ length: 5 }, () => complete()));

    expect(createFactor).toHaveBeenCalledTimes(1);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ statusCode: 404, details: { registrationId: 'not found' } });
    }
  });

  it('is spent even when creating the factor fails', async () => {
    const complete = await start[kind]();
    createFactor.mockRejectedValueOnce(new Error('database down'));

    await expect(complete()).rejects.toThrow('database down');
    await expect(complete()).rejects.toMatchObject({ statusCode: 404 });
  });
});
