import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('qrcode', () => ({
  toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,MOCKQR'),
}));

import { toDataURL } from 'qrcode';
import { AuthenticatorFactorService, AuthenticatorFactorServiceOptions } from '../../../src/factors/authenticator/authenticator.factor.service.js';
import type { AuthenticatorFactorRepository, AuthenticatorFactor } from '../../../src/factors/authenticator/authenticator.factor.repository.js';
import type { OtpProvider } from '../../../src/providers/otp.provider.js';
import type { CacheProvider } from '@maroonedsoftware/cache';
import type { EncryptionProvider } from '@maroonedsoftware/encryption';
import { Duration } from 'luxon';
import { hashSetupBinding } from '../../../src/factors/setup.binding.js';

const makeCacheProvider = () => {
  const provider = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
    add: vi.fn().mockResolvedValue(true),
    delete: vi.fn().mockResolvedValue(null),
    // Finds whatever a test stubs `get` with.
    take: vi.fn((key: string) => provider.get(key)),
  };
  return provider as unknown as CacheProvider;
};

// A stateful in-memory cache, needed to exercise the per-actor+factor failed-attempt counter across calls.
const makeStatefulCache = (initial: Record<string, string> = {}) => {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    update: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    add: vi.fn(async (key: string, value: string) => {
      if (store.has(key)) return false;
      store.set(key, value);
      return true;
    }),
    delete: vi.fn(async (key: string) => {
      const existed = store.has(key);
      store.delete(key);
      return existed ? key : null;
    }),
    take: vi.fn(async (key: string) => {
      const value = store.get(key) ?? null;
      store.delete(key);
      return value;
    }),
  } as unknown as CacheProvider;
};

const makeOtpProvider = () =>
  ({
    createSecret: vi.fn().mockReturnValue('TESTSECRET'),
    generate: vi.fn().mockReturnValue('123456'),
    validate: vi.fn().mockReturnValue(true),
    validateWithCounter: vi.fn().mockReturnValue(0),
    generateURI: vi.fn().mockReturnValue('otpauth://totp/Example:actor-1?secret=TESTSECRET'),
  }) as unknown as OtpProvider;

const makeEncryptionProvider = () =>
  ({
    encrypt: vi.fn().mockReturnValue('encrypted-secret'),
    decrypt: vi.fn().mockReturnValue('TESTSECRET'),
  }) as unknown as EncryptionProvider;

const makeRepository = () =>
  ({
    createFactor: vi.fn(),
    getFactor: vi.fn(),
    deleteFactor: vi.fn(),
    updateFactorCounter: vi.fn(),
  }) as unknown as AuthenticatorFactorRepository;

const makeAuthenticatorFactor = (overrides: Partial<AuthenticatorFactor> = {}): AuthenticatorFactor => ({
  id: 'factor-1',
  actorId: 'actor-1',
  active: true,
  secretHash: 'encrypted-secret',
  type: 'totp',
  algorithm: 'sha1',
  counter: 0,
  periodSeconds: 30,
  tokenLength: 6,
  ...overrides,
});

const makeOptions = () =>
  new AuthenticatorFactorServiceOptions('TestApp', Duration.fromObject({ minutes: 30 }), Duration.fromObject({ hours: 4 }), undefined, undefined, {
    type: 'totp',
    algorithm: 'sha1',
    counter: 0,
    periodSeconds: 30,
    tokenLength: 6,
  });

const makeRegistrationPayload = (overrides = {}) => ({
  id: 'reg-id-1',
  actorId: 'actor-1',
  secretHash: 'encrypted-secret',
  expiresAt: Math.floor(Date.now() / 1000) + 1800,
  issuedAt: Math.floor(Date.now() / 1000),
  otpOptions: { type: 'totp' as const, algorithm: 'sha1' as const, counter: 0, periodSeconds: 30, tokenLength: 6 },
  uri: 'otpauth://totp/Example:actor-1?secret=TESTSECRET',
  ...overrides,
});

describe('AuthenticatorFactorService', () => {
  let cache: ReturnType<typeof makeCacheProvider>;
  let otpProvider: ReturnType<typeof makeOtpProvider>;
  let encryptionProvider: ReturnType<typeof makeEncryptionProvider>;
  let repo: ReturnType<typeof makeRepository>;
  let service: AuthenticatorFactorService;

  beforeEach(() => {
    vi.clearAllMocks();
    cache = makeCacheProvider();
    otpProvider = makeOtpProvider();
    encryptionProvider = makeEncryptionProvider();
    repo = makeRepository();
    service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, cache);
  });

  describe('registerAuthenticatorFactor', () => {
    it('generates a secret via otpProvider.createSecret', async () => {
      await service.registerAuthenticatorFactor('actor-1');
      expect(otpProvider.createSecret).toHaveBeenCalledOnce();
    });

    it('encrypts the secret and stores the hash', async () => {
      await service.registerAuthenticatorFactor('actor-1');
      expect(encryptionProvider.encrypt).toHaveBeenCalledWith('TESTSECRET');
    });

    it('generates a provisioning URI with the configured issuer', async () => {
      await service.registerAuthenticatorFactor('actor-1');
      expect(otpProvider.generateURI).toHaveBeenCalledWith('TESTSECRET', expect.any(Object), { issuer: 'TestApp' });
    });

    it('generates a QR code data URL from the provisioning URI', async () => {
      await service.registerAuthenticatorFactor('actor-1');
      expect(toDataURL).toHaveBeenCalledWith('otpauth://totp/Example:actor-1?secret=TESTSECRET');
    });

    it('caches the registration payload under the registration id and the actor id', async () => {
      await service.registerAuthenticatorFactor('actor-1');

      // Two cache.set calls: payload under registrationId, registrationId under actorId.
      expect(cache.set).toHaveBeenCalledTimes(2);
      const [firstCall, secondCall] = vi.mocked(cache.set).mock.calls;
      const [payloadKey, payloadJson] = firstCall!;
      expect(payloadKey).toMatch(/^authenticator_factor_registration_/);
      const payload = JSON.parse(payloadJson as string);
      expect(payload.actorId).toBe('actor-1');
      expect(payload.secretHash).toBe('encrypted-secret');
      expect(payload.uri).toBe('otpauth://totp/Example:actor-1?secret=TESTSECRET');
      expect(payload.qrCode).toBeUndefined();
      expect(secondCall![0]).toBe('authenticator_factor_registration_actor-1');
      expect(secondCall![1]).toBe(payload.id);
    });

    it('returns registrationId, secret, uri, qrCode, expiresAt, issuedAt, and alreadyRegistered=false', async () => {
      const result = await service.registerAuthenticatorFactor('actor-1');
      expect(result.registrationId).toBeTruthy();
      expect(result.secret).toBe('TESTSECRET');
      expect(result.uri).toBe('otpauth://totp/Example:actor-1?secret=TESTSECRET');
      expect(result.qrCode).toBe('data:image/png;base64,MOCKQR');
      expect(result.expiresAt).toBeDefined();
      expect(result.issuedAt).toBeDefined();
      expect(result.alreadyRegistered).toBe(false);
    });

    it('returns the existing pending registration with alreadyRegistered=true when one is cached for the actor with the same binding', async () => {
      const payload = makeRegistrationPayload({ uri: 'otpauth://cached', bindingHash: hashSetupBinding('session-a') });
      cache.get = vi.fn().mockResolvedValueOnce('reg-id-1').mockResolvedValueOnce(JSON.stringify(payload));

      const result = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, undefined, 'session-a');

      expect(result.registrationId).toBe('reg-id-1');
      expect(result.alreadyRegistered).toBe(true);
      expect(result.uri).toBe('otpauth://cached');
      // Rebuilt from the cached URI rather than read from the cache.
      expect(toDataURL).toHaveBeenCalledWith('otpauth://cached');
      expect(result.qrCode).toBe('data:image/png;base64,MOCKQR');
      expect(result.secret).toBe('TESTSECRET');
      expect(otpProvider.createSecret).not.toHaveBeenCalled();
      expect(cache.set).not.toHaveBeenCalled();
    });

    it('applies custom OTP options over defaults', async () => {
      await service.registerAuthenticatorFactor('actor-1', undefined, {
        type: 'totp',
        algorithm: 'sha256',
        periodSeconds: 60,
        tokenLength: 8,
        counter: 0,
      });
      expect(otpProvider.generateURI).toHaveBeenCalledWith(
        'TESTSECRET',
        expect.objectContaining({ algorithm: 'sha256', periodSeconds: 60, tokenLength: 8 }),
        { issuer: 'TestApp' },
      );
    });

    it('rebuilds the QR code from the URI for a setup cached by an earlier release with a qrCode field', async () => {
      const payload = makeRegistrationPayload({ uri: 'otpauth://legacy', qrCode: 'data:image/png;base64,STALEQR' });
      cache.get = vi.fn().mockResolvedValueOnce(JSON.stringify(payload));

      const result = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-id-1');

      expect(result.alreadyRegistered).toBe(true);
      expect(toDataURL).toHaveBeenCalledWith('otpauth://legacy');
      expect(result.qrCode).toBe('data:image/png;base64,MOCKQR');
    });

    describe('one open setup per actor', () => {
      it('leaves only the newest setup cached when each call supplies a new id', async () => {
        const statefulCache = makeStatefulCache();
        service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);

        await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-a');
        await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-b');
        await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-c');

        expect(vi.mocked(statefulCache.delete).mock.calls.map(([key]) => key)).toEqual([
          'authenticator_factor_registration_reg-a',
          'authenticator_factor_registration_reg-b',
        ]);
        expect(await service.hasPendingRegistration('reg-a')).toBe(false);
        expect(await service.hasPendingRegistration('reg-b')).toBe(false);
        expect(await service.hasPendingRegistration('reg-c')).toBe(true);
        expect(await statefulCache.get('authenticator_factor_registration_actor-1')).toBe('reg-c');
      });

      it("leaves other actors' setups alone", async () => {
        const statefulCache = makeStatefulCache();
        service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);

        await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-a');
        await service.registerAuthenticatorFactor('actor-2', undefined, undefined, 'reg-b');

        expect(await service.hasPendingRegistration('reg-a')).toBe(true);
        expect(await service.hasPendingRegistration('reg-b')).toBe(true);
      });

      it('still returns the open setup when called again with its id', async () => {
        const statefulCache = makeStatefulCache();
        service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);

        const first = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-a');
        const byId = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-a');

        expect(first.alreadyRegistered).toBe(false);
        expect(byId).toMatchObject({ registrationId: 'reg-a', alreadyRegistered: true });
        expect(otpProvider.createSecret).toHaveBeenCalledOnce();
        expect(await service.hasPendingRegistration('reg-a')).toBe(true);
      });

      it('answers 404 when a superseded setup is completed, and completes the newest one', async () => {
        const statefulCache = makeStatefulCache();
        service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
        repo.createFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());

        await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-a');
        await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-b');

        await expect(service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-a', '123456')).rejects.toMatchObject({
          statusCode: 404,
          details: { registrationId: 'not found' },
        });
        await expect(service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-b', '123456')).resolves.toBeDefined();
        expect(repo.createFactor).toHaveBeenCalledOnce();
      });
    });

    it("refuses a registrationId that names another actor's setup, without revealing or replacing it", async () => {
      const statefulCache = makeStatefulCache();
      service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
      await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-a');
      const before = await statefulCache.get('authenticator_factor_registration_reg-a');

      await expect(service.registerAuthenticatorFactor('actor-2', undefined, undefined, 'reg-a')).rejects.toMatchObject({
        statusCode: 400,
        details: { registrationId: 'invalid registration' },
      });
      expect(await statefulCache.get('authenticator_factor_registration_reg-a')).toBe(before);
      expect(await statefulCache.get('authenticator_factor_registration_actor-2')).toBeNull();
    });

    describe('binding', () => {
      let statefulCache: ReturnType<typeof makeStatefulCache>;

      beforeEach(() => {
        statefulCache = makeStatefulCache();
        service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
        repo.createFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());
        vi.mocked(otpProvider.createSecret).mockReturnValueOnce('SECRET-1').mockReturnValueOnce('SECRET-2').mockReturnValueOnce('SECRET-3');
        vi.mocked(encryptionProvider.encrypt).mockImplementation(value => `enc:${value}`);
        vi.mocked(encryptionProvider.decrypt).mockImplementation(value => value.replace(/^enc:/, ''));
      });

      it('never hands the open secret to an id-less call without a binding', async () => {
        const first = await service.registerAuthenticatorFactor('actor-1');
        const second = await service.registerAuthenticatorFactor('actor-1');

        expect(second.alreadyRegistered).toBe(false);
        expect(second.secret).not.toBe(first.secret);
        expect(second.registrationId).not.toBe(first.registrationId);
        expect(await service.hasPendingRegistration(first.registrationId)).toBe(false);
      });

      it('resumes the open setup for the same binding', async () => {
        const first = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, undefined, 'session-a');
        const again = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, undefined, 'session-a');

        expect(again).toMatchObject({ registrationId: first.registrationId, secret: first.secret, alreadyRegistered: true });
        expect(otpProvider.createSecret).toHaveBeenCalledOnce();
      });

      it('supersedes the open setup for another binding or for none, and issues a fresh secret', async () => {
        const first = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, undefined, 'session-a');
        const other = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, undefined, 'session-b');

        expect(other.alreadyRegistered).toBe(false);
        expect(other.secret).toBe('SECRET-2');
        expect(await service.hasPendingRegistration(first.registrationId)).toBe(false);

        const unbound = await service.registerAuthenticatorFactor('actor-1');
        expect(unbound).toMatchObject({ alreadyRegistered: false, secret: 'SECRET-3' });
        expect(await service.hasPendingRegistration(other.registrationId)).toBe(false);
      });

      it('supersedes a setup named by id when the binding differs', async () => {
        await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-a', 'session-a');
        const other = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, 'reg-a', 'session-b');

        expect(other).toMatchObject({ registrationId: 'reg-a', alreadyRegistered: false, secret: 'SECRET-2' });
      });

      it('stores only a digest of the binding', async () => {
        const { registrationId } = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, undefined, 'session-a');

        const raw = (await statefulCache.get(`authenticator_factor_registration_${registrationId}`))!;
        expect(raw).not.toContain('session-a');
        expect(JSON.parse(raw).bindingHash).toBe(hashSetupBinding('session-a'));
      });

      it('completes a bound setup only with its binding', async () => {
        const { registrationId } = await service.registerAuthenticatorFactor('actor-1', undefined, undefined, undefined, 'session-a');

        for (const binding of [undefined, 'session-b']) {
          await expect(service.createAuthenticatorFactorFromRegistration('actor-1', registrationId, '123456', binding)).rejects.toMatchObject({
            statusCode: 400,
            details: { binding: 'invalid binding' },
          });
        }
        expect(otpProvider.validate).not.toHaveBeenCalled();

        await expect(service.createAuthenticatorFactorFromRegistration('actor-1', registrationId, '123456', 'session-a')).resolves.toBeDefined();
      });

      it('completes an unbound setup, including one cached before bindings existed, whatever binding is passed', async () => {
        await statefulCache.set(
          'authenticator_factor_registration_reg-id-1',
          JSON.stringify(makeRegistrationPayload()),
          Duration.fromObject({ minutes: 5 }),
        );

        await expect(service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-id-1', '123456', 'session-a')).resolves.toBeDefined();
      });
    });

    it('persists the supplied label on the cached registration payload', async () => {
      await service.registerAuthenticatorFactor('actor-1', 'Personal phone');

      const [firstCall] = vi.mocked(cache.set).mock.calls;
      const payload = JSON.parse(firstCall![1] as string);
      expect(payload.label).toBe('Personal phone');
    });
  });

  describe('createAuthenticatorFactorFromRegistration', () => {
    it('completes a setup cached by an earlier release, which also stored the QR code', async () => {
      const statefulCache = makeStatefulCache({
        'authenticator_factor_registration_reg-id-1': JSON.stringify(makeRegistrationPayload({ qrCode: 'data:image/png;base64,LEGACYQR' })),
        'authenticator_factor_registration_actor-1': 'reg-id-1',
      });
      service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
      repo.createFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());

      const factor = await service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-id-1', '123456');

      expect(factor.id).toBe('factor-1');
      expect(repo.createFactor).toHaveBeenCalledWith('actor-1', expect.objectContaining({ secretHash: 'encrypted-secret' }));
      expect(await service.hasPendingRegistration('reg-id-1')).toBe(false);
    });

    it('throws 404 when the registration does not exist', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await expect(service.createAuthenticatorFactorFromRegistration('actor-1', 'missing-reg', '123456')).rejects.toMatchObject({
        statusCode: 404,
        details: { registrationId: 'not found' },
      });
    });

    it('throws 400 when the actorId does not match the registration', async () => {
      const payload = makeRegistrationPayload({ actorId: 'actor-1' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      await expect(service.createAuthenticatorFactorFromRegistration('actor-2', 'reg-id-1', '123456')).rejects.toMatchObject({
        statusCode: 400,
        details: { actorId: 'invalid actor' },
      });
    });

    it('throws 401 when the OTP code is invalid', async () => {
      const payload = makeRegistrationPayload();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(undefined);
      await expect(service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-id-1', 'wrong')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('decrypts the secret before validating the code', async () => {
      const payload = makeRegistrationPayload();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.createFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());
      await service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-id-1', '123456');
      expect(encryptionProvider.decrypt).toHaveBeenCalledWith('encrypted-secret');
    });

    it('validates the code against the decrypted secret', async () => {
      const payload = makeRegistrationPayload();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.createFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());
      await service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-id-1', '123456');
      expect(otpProvider.validateWithCounter).toHaveBeenCalledWith('123456', 'TESTSECRET', payload.otpOptions);
    });

    it('persists the factor with the encrypted secret hash', async () => {
      const payload = makeRegistrationPayload();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.createFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());
      await service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-id-1', '123456');
      expect(repo.createFactor).toHaveBeenCalledWith('actor-1', expect.objectContaining({ secretHash: 'encrypted-secret' }));
    });

    it('forwards the cached label to the repository on factor creation', async () => {
      const payload = makeRegistrationPayload({ label: 'Personal phone' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.createFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());

      await service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-id-1', '123456');

      expect(repo.createFactor).toHaveBeenCalledWith('actor-1', expect.objectContaining({ label: 'Personal phone' }));
    });

    it('returns the new factor on success', async () => {
      const payload = makeRegistrationPayload();
      const factor = makeAuthenticatorFactor({ id: 'new-factor-id' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.createFactor = vi.fn().mockResolvedValue(factor);
      const result = await service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-id-1', '123456');
      expect(result).toBe(factor);
    });

    it('deletes the cached registration entries after a successful registration', async () => {
      const statefulCache = makeStatefulCache({
        'authenticator_factor_registration_reg-id-1': JSON.stringify(makeRegistrationPayload()),
        'authenticator_factor_registration_actor-1': 'reg-id-1',
      });
      service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
      repo.createFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());

      await service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-id-1', '123456');

      expect(statefulCache.take).toHaveBeenCalledWith('authenticator_factor_registration_reg-id-1');
      expect(statefulCache.delete).toHaveBeenCalledWith('authenticator_factor_registration_actor-1');
      expect(await statefulCache.get('authenticator_factor_registration_actor-1')).toBeNull();
    });

    it("keeps the actor's pointer when it names a newer setup than the one completed", async () => {
      // Two setups open at once: left by an earlier release, or a newer one
      // started while this completion ran.
      const statefulCache = makeStatefulCache({
        'authenticator_factor_registration_reg-old': JSON.stringify(makeRegistrationPayload({ id: 'reg-old' })),
        'authenticator_factor_registration_reg-new': JSON.stringify(makeRegistrationPayload({ id: 'reg-new' })),
        'authenticator_factor_registration_actor-1': 'reg-new',
      });
      service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
      repo.createFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());

      await service.createAuthenticatorFactorFromRegistration('actor-1', 'reg-old', '123456');

      expect(await statefulCache.get('authenticator_factor_registration_actor-1')).toBe('reg-new');
      expect(await service.hasPendingRegistration('reg-new')).toBe(true);
    });
  });

  describe('hasPendingRegistration', () => {
    it('returns true when the registration is cached', async () => {
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(makeRegistrationPayload()));
      await expect(service.hasPendingRegistration('reg-id-1')).resolves.toBe(true);
    });

    it('returns false when the registration is not cached', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await expect(service.hasPendingRegistration('missing-reg')).resolves.toBe(false);
    });

    it('looks up under the registration cache key namespace', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await service.hasPendingRegistration('reg-id-1');
      expect(cache.get).toHaveBeenCalledWith(expect.stringMatching(/^authenticator_factor_registration_/));
    });
  });

  describe('validateFactor', () => {
    it('throws 401 when the factor does not exist', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(undefined);
      await expect(service.validateFactor('actor-1', 'factor-1', '123456')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('throws 401 when the factor is not active', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor({ active: false }));
      await expect(service.validateFactor('actor-1', 'factor-1', '123456')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('throws 401 when the OTP code is invalid', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(undefined);
      await expect(service.validateFactor('actor-1', 'factor-1', 'wrong')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('decrypts the secret hash before validating', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());
      await service.validateFactor('actor-1', 'factor-1', '123456');
      expect(encryptionProvider.decrypt).toHaveBeenCalledWith('encrypted-secret');
    });

    it('validates the code against the decrypted secret and factor options', async () => {
      const factor = makeAuthenticatorFactor();
      repo.getFactor = vi.fn().mockResolvedValue(factor);
      await service.validateFactor('actor-1', 'factor-1', '123456');
      expect(otpProvider.validateWithCounter).toHaveBeenCalledWith('123456', 'TESTSECRET', factor);
    });

    it('returns the verified factor for a valid code', async () => {
      const factor = makeAuthenticatorFactor();
      repo.getFactor = vi.fn().mockResolvedValue(factor);
      await expect(service.validateFactor('actor-1', 'factor-1', '123456')).resolves.toBe(factor);
    });

    it('records a failed attempt in the cache on an invalid code', async () => {
      const statefulCache = makeStatefulCache();
      service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(undefined);

      await expect(service.validateFactor('actor-1', 'factor-1', 'wrong')).rejects.toMatchObject({ statusCode: 401 });

      expect(statefulCache.add).toHaveBeenCalledWith('authenticator_factor_attempts_actor-1_factor-1_1', '1', {
        ttl: expect.anything(),
      });
      expect(await statefulCache.get('authenticator_factor_attempts_actor-1_factor-1_1')).toBe('1');
    });

    it('clears the failed-attempt counter on a successful validation', async () => {
      const statefulCache = makeStatefulCache({
        'authenticator_factor_attempts_actor-1_factor-1_1': '1',
        'authenticator_factor_attempts_actor-1_factor-1_2': '1',
      });
      service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(0);

      await service.validateFactor('actor-1', 'factor-1', '123456');

      for (const slot of [1, 2, 3]) {
        expect(await statefulCache.get(`authenticator_factor_attempts_actor-1_factor-1_${slot}`)).toBeNull();
      }
    });

    it('blocks further attempts with a 429 once the attempt budget is exhausted within the window', async () => {
      const statefulCache = makeStatefulCache();
      service = new AuthenticatorFactorService(
        { ...makeOptions(), maxValidationAttempts: 5, validationAttemptWindow: Duration.fromObject({ minutes: 5 }) },
        otpProvider,
        repo,
        encryptionProvider,
        statefulCache,
      );
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor());
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(undefined);

      // 5 failed attempts are allowed, each returning an invalid-code 401.
      for (let i = 0; i < 5; i++) {
        await expect(service.validateFactor('actor-1', 'factor-1', 'wrong')).rejects.toMatchObject({ statusCode: 401 });
      }

      // The 6th attempt is blocked with a 429 — even a valid code cannot get through.
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(0);
      await expect(service.validateFactor('actor-1', 'factor-1', '123456')).rejects.toMatchObject({ statusCode: 429 });
    });

    it('advances a hotp factor past the counter that matched', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor({ type: 'hotp', counter: 7 }));
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(8);

      await service.validateFactor('actor-1', 'factor-1', '123456');

      expect(repo.updateFactorCounter).toHaveBeenCalledWith('actor-1', 'factor-1', 9);
    });

    it('rejects a hotp code presented a second time', async () => {
      // A stored counter that never moves is what made replay possible; the repository
      // is the source of truth, so drive it from what updateFactorCounter recorded.
      let stored = 7;
      repo.getFactor = vi.fn(async () => makeAuthenticatorFactor({ type: 'hotp', counter: stored }));
      repo.updateFactorCounter = vi.fn(async (_actorId: string, _factorId: string, counter: number) => {
        stored = counter;
      });
      vi.mocked(otpProvider.validateWithCounter).mockImplementation((_otp, _secret, options) =>
        (options as { counter: number }).counter === 7 ? 7 : undefined,
      );

      await service.validateFactor('actor-1', 'factor-1', '123456');
      await expect(service.validateFactor('actor-1', 'factor-1', '123456')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('does not touch the stored counter for a totp factor', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor({ type: 'totp' }));
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(58000000);

      await service.validateFactor('actor-1', 'factor-1', '123456');

      expect(repo.updateFactorCounter).not.toHaveBeenCalled();
    });

    it('rejects a totp code replayed within its drift window', async () => {
      const statefulCache = makeStatefulCache();
      service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor({ type: 'totp' }));
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(58000000);

      await expect(service.validateFactor('actor-1', 'factor-1', '123456')).resolves.toBeDefined();
      await expect(service.validateFactor('actor-1', 'factor-1', '123456')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('marks the consumed totp step under a key scoped to the actor, factor, and step', async () => {
      const statefulCache = makeStatefulCache();
      service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor({ type: 'totp' }));
      vi.mocked(otpProvider.validateWithCounter).mockReturnValue(58000000);

      await service.validateFactor('actor-1', 'factor-1', '123456');

      expect(statefulCache.add).toHaveBeenCalledWith('authenticator_factor_consumed_actor-1_factor-1_58000000', '1', expect.anything());
    });

    it('still accepts a different totp step after one has been consumed', async () => {
      const statefulCache = makeStatefulCache();
      service = new AuthenticatorFactorService(makeOptions(), otpProvider, repo, encryptionProvider, statefulCache);
      repo.getFactor = vi.fn().mockResolvedValue(makeAuthenticatorFactor({ type: 'totp' }));
      vi.mocked(otpProvider.validateWithCounter).mockReturnValueOnce(58000000).mockReturnValueOnce(58000001);

      await expect(service.validateFactor('actor-1', 'factor-1', '123456')).resolves.toBeDefined();
      await expect(service.validateFactor('actor-1', 'factor-1', '654321')).resolves.toBeDefined();
    });
  });

  describe('deleteFactor', () => {
    it('delegates deletion to the repository', async () => {
      repo.deleteFactor = vi.fn().mockResolvedValue(undefined);
      await service.deleteFactor('actor-1', 'factor-1');
      expect(repo.deleteFactor).toHaveBeenCalledWith('actor-1', 'factor-1');
    });

    it('resolves without throwing', async () => {
      repo.deleteFactor = vi.fn().mockResolvedValue(undefined);
      await expect(service.deleteFactor('actor-1', 'factor-1')).resolves.toBeUndefined();
    });
  });
});
