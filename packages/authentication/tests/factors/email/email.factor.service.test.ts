import { describe, it, expect, vi, beforeEach } from 'vitest';

import { EmailFactorService, EmailFactorServiceOptions } from '../../../src/factors/email/email.factor.service.js';
import type { EmailFactorRepository, EmailFactor } from '../../../src/factors/email/email.factor.repository.js';
import type { OtpProvider } from '../../../src/providers/otp.provider.js';
import type { PolicyService } from '@maroonedsoftware/policies';
import type { CacheProvider } from '@maroonedsoftware/cache';
import { Duration, DateTime } from 'luxon';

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

// A stateful in-memory cache, needed to exercise attempt counting that persists across verify calls.
const makeStatefulCache = (initial: Record<string, string> = {}) => {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    add: vi.fn(async (key: string, value: string) => {
      if (store.has(key)) return false;
      store.set(key, value);
      return true;
    }),
    update: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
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
  }) as unknown as OtpProvider;

const makeEmailFactorRepository = () =>
  ({
    createFactor: vi.fn(),
    findFactor: vi.fn().mockResolvedValue(undefined),
    lookupFactor: vi.fn().mockResolvedValue(undefined),
    listFactors: vi.fn().mockResolvedValue([]),
    isDomainInviteOnly: vi.fn().mockResolvedValue(false),
    getFactor: vi.fn(),
    deleteFactor: vi.fn(),
  }) as unknown as EmailFactorRepository;

const makePolicyService = () =>
  ({
    check: vi.fn().mockResolvedValue({ allowed: true }),
    assert: vi.fn().mockResolvedValue(undefined),
  }) as unknown as PolicyService;

const makeEmailFactor = (overrides: Partial<EmailFactor> = {}): EmailFactor => ({
  id: 'factor-1',
  actorId: 'actor-1',
  active: true,
  value: 'user@example.com',
  ...overrides,
});

const makeOptions = (maxVerificationAttempts?: number) =>
  new EmailFactorServiceOptions(Duration.fromObject({ minutes: 10 }), Duration.fromObject({ minutes: 30 }), undefined, maxVerificationAttempts);

const makeRegistrationPayload = (overrides = {}) => ({
  id: 'reg-id-1',
  verificationMethod: 'code' as const,
  secret: 'TESTSECRET',
  code: '123456',
  expiresAt: DateTime.utc().plus({ minutes: 10 }).toUnixInteger(),
  issuedAt: DateTime.utc().toUnixInteger(),
  value: 'user@example.com',
  ...overrides,
});

const makeChallengePayload = (overrides = {}) => ({
  id: 'chal-id-1',
  verificationMethod: 'code' as const,
  secret: 'TESTSECRET',
  code: '123456',
  expiresAt: DateTime.utc().plus({ minutes: 10 }).toUnixInteger(),
  issuedAt: DateTime.utc().toUnixInteger(),
  actorId: 'actor-1',
  factorId: 'factor-1',
  ...overrides,
});

describe('EmailFactorService', () => {
  let cache: ReturnType<typeof makeCacheProvider>;
  let otpProvider: ReturnType<typeof makeOtpProvider>;
  let repo: ReturnType<typeof makeEmailFactorRepository>;
  let policyService: ReturnType<typeof makePolicyService>;
  let service: EmailFactorService;

  beforeEach(() => {
    vi.clearAllMocks();
    cache = makeCacheProvider();
    otpProvider = makeOtpProvider();
    repo = makeEmailFactorRepository();
    policyService = makePolicyService();
    service = new EmailFactorService(makeOptions(), repo, otpProvider, cache, policyService);
  });

  describe('registerEmailFactor', () => {
    it("throws 400 with 'invalid email format' when the email.allowed policy denies with reason 'invalid_format'", async () => {
      vi.mocked(policyService.check).mockResolvedValue({ allowed: false, reason: 'invalid_format' });
      await expect(service.registerEmailFactor('not-an-email', 'code')).rejects.toMatchObject({
        statusCode: 400,
        details: { value: 'invalid email format' },
      });
    });

    it("throws 400 with 'email is not allowed' when the email.allowed policy denies with reason 'deny_list'", async () => {
      vi.mocked(policyService.check).mockResolvedValue({ allowed: false, reason: 'deny_list' });
      await expect(service.registerEmailFactor('user@disposable.com', 'code')).rejects.toMatchObject({
        statusCode: 400,
        details: { value: 'email is not allowed' },
      });
    });

    it('passes through a custom deny reason string unchanged', async () => {
      vi.mocked(policyService.check).mockResolvedValue({ allowed: false, reason: 'mx_lookup_failed' });
      await expect(service.registerEmailFactor('user@example.com', 'code')).rejects.toMatchObject({
        statusCode: 400,
        details: { value: 'mx_lookup_failed' },
      });
    });

    it("invokes the 'auth.factor.email.allowed' policy with the normalized email value", async () => {
      await service.registerEmailFactor('  USER@Example.COM  ', 'code');
      expect(policyService.check).toHaveBeenCalledWith('auth.factor.email.allowed', { value: 'user@example.com' });
    });

    it('returns the existing pending registration with alreadyRegistered=true when one is cached', async () => {
      const payload = makeRegistrationPayload();
      cache.get = vi.fn().mockResolvedValueOnce('reg-id-1').mockResolvedValueOnce(JSON.stringify(payload));

      const result = await service.registerEmailFactor('user@example.com', 'code');

      expect(result.registrationId).toBe('reg-id-1');
      expect(result.code).toBe('123456');
      expect(result.alreadyRegistered).toBe(true);
      expect(DateTime.isDateTime(result.expiresAt)).toBe(true);
      expect(result.expiresAt.toUnixInteger()).toBe(payload.expiresAt);
      expect(DateTime.isDateTime(result.issuedAt)).toBe(true);
      expect(result.issuedAt.toUnixInteger()).toBe(payload.issuedAt);
    });

    it('skips invite-only and existence checks when a pending registration is cached', async () => {
      const payload = makeRegistrationPayload();
      cache.get = vi.fn().mockResolvedValueOnce('reg-id-1').mockResolvedValueOnce(JSON.stringify(payload));
      repo.isDomainInviteOnly = vi.fn().mockResolvedValue(true);
      repo.findFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      const result = await service.registerEmailFactor('user@example.com', 'code');

      expect(result.alreadyRegistered).toBe(true);
      expect(repo.isDomainInviteOnly).not.toHaveBeenCalled();
      expect(repo.findFactor).not.toHaveBeenCalled();
    });

    it('throws 403 when the email domain is invite-only', async () => {
      repo.isDomainInviteOnly = vi.fn().mockResolvedValue(true);
      await expect(service.registerEmailFactor('user@invite-only.com', 'code')).rejects.toMatchObject({
        statusCode: 403,
        details: { email: 'Must be invited to register' },
      });
      expect(repo.isDomainInviteOnly).toHaveBeenCalledWith('invite-only.com');
    });

    it('checks the email.allowed policy before checking invite-only', async () => {
      vi.mocked(policyService.check).mockResolvedValue({ allowed: false, reason: 'deny_list' });
      repo.isDomainInviteOnly = vi.fn().mockResolvedValue(true);

      await expect(service.registerEmailFactor('user@disposable.com', 'code')).rejects.toMatchObject({
        statusCode: 400,
      });
      expect(repo.isDomainInviteOnly).not.toHaveBeenCalled();
    });

    it('checks invite-only before checking whether the email already exists', async () => {
      repo.isDomainInviteOnly = vi.fn().mockResolvedValue(true);
      repo.findFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      await expect(service.registerEmailFactor('user@invite-only.com', 'code')).rejects.toMatchObject({
        statusCode: 403,
      });
      expect(repo.findFactor).not.toHaveBeenCalled();
    });

    it('throws 409 when findFactor returns an existing factor', async () => {
      repo.findFactor = vi.fn().mockResolvedValue(makeEmailFactor());
      await expect(service.registerEmailFactor('user@example.com', 'code')).rejects.toMatchObject({
        statusCode: 409,
        details: { method: 'already registered' },
      });
    });

    it('creates a registration and returns registrationId, code, expiresAt, issuedAt, and alreadyRegistered=false', async () => {
      const result = await service.registerEmailFactor('user@example.com', 'code');

      expect(result.code).toBe('123456');
      expect(result.registrationId).toBeTruthy();
      expect(DateTime.isDateTime(result.expiresAt)).toBe(true);
      expect(DateTime.isDateTime(result.issuedAt)).toBe(true);
      // expiresAt is otpExpiration after issuedAt.
      expect(result.expiresAt.toUnixInteger() - result.issuedAt.toUnixInteger()).toBe(Math.round(makeOptions().otpExpiration.as('seconds')));
      expect(result.alreadyRegistered).toBe(false);
    });

    it('caches the registration payload under the registration id and value keys', async () => {
      await service.registerEmailFactor('user@example.com', 'code');

      // Two cache.set calls: one for the payload, one for the value → id lookup
      expect(cache.set).toHaveBeenCalledTimes(2);
    });

    it('uses magic link expiration for magiclink method', async () => {
      await service.registerEmailFactor('user@example.com', 'magiclink');

      // Ensure a registration was cached (secret is empty for magiclink)
      expect(cache.set).toHaveBeenCalled();
      const [firstCall] = vi.mocked(cache.set).mock.calls;
      const payload = JSON.parse(firstCall![1] as string);
      expect(payload.verificationMethod).toBe('magiclink');
      expect(payload.secret).toBe('');
    });

    it('persists the normalized email in the registration payload', async () => {
      await service.registerEmailFactor('  USER@Example.COM  ', 'code');

      const [firstCall] = vi.mocked(cache.set).mock.calls;
      const payload = JSON.parse(firstCall![1] as string);
      expect(payload.value).toBe('user@example.com');
    });
  });

  describe('createEmailFactorFromRegistration', () => {
    it('throws 404 when the registration does not exist', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await expect(service.createEmailFactorFromRegistration('actor-1', 'missing-reg', '123456')).rejects.toMatchObject({
        statusCode: 404,
        details: { registrationId: 'not found' },
      });
    });

    it('throws 400 when the OTP code is invalid for a code-based registration', async () => {
      const payload = makeRegistrationPayload({ verificationMethod: 'code' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      vi.mocked(otpProvider.validate).mockReturnValue(false);

      await expect(service.createEmailFactorFromRegistration('actor-1', 'reg-id-1', 'wrong')).rejects.toMatchObject({
        statusCode: 400,
        details: { code: 'invalid code' },
      });
    });

    it('throws 400 when the token does not match for a magiclink-based registration', async () => {
      const payload = makeRegistrationPayload({ verificationMethod: 'magiclink', code: 'correct-token' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));

      await expect(service.createEmailFactorFromRegistration('actor-1', 'reg-id-1', 'wrong-token')).rejects.toMatchObject({
        statusCode: 400,
        details: { code: 'invalid magiclink' },
      });
    });

    it('calls repository.createFactor and returns the factor for a valid code', async () => {
      const payload = makeRegistrationPayload({ verificationMethod: 'code' });
      const factor = makeEmailFactor();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      vi.mocked(otpProvider.validate).mockReturnValue(true);
      repo.createFactor = vi.fn().mockResolvedValue(factor);

      const result = await service.createEmailFactorFromRegistration('actor-1', 'reg-id-1', '123456');

      expect(repo.createFactor).toHaveBeenCalledWith('actor-1', 'user@example.com');
      expect(result).toBe(factor);
    });

    it('calls repository.createFactor and returns the factor for a valid magiclink', async () => {
      const payload = makeRegistrationPayload({ verificationMethod: 'magiclink', code: 'my-magic-token' });
      const factor = makeEmailFactor();
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.createFactor = vi.fn().mockResolvedValue(factor);

      const result = await service.createEmailFactorFromRegistration('actor-1', 'reg-id-1', 'my-magic-token');

      expect(repo.createFactor).toHaveBeenCalledWith('actor-1', 'user@example.com');
      expect(result).toBe(factor);
    });

    it('deletes the cached registration entries after a successful registration', async () => {
      const payload = makeRegistrationPayload({ verificationMethod: 'code', value: 'user@example.com' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      vi.mocked(otpProvider.validate).mockReturnValue(true);
      repo.createFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      await service.createEmailFactorFromRegistration('actor-1', 'reg-id-1', '123456');

      expect(cache.take).toHaveBeenCalledWith('email_factor_registration_reg-id-1');
      expect(cache.delete).toHaveBeenCalledWith('email_factor_registration_user@example.com');
    });
  });

  describe('issueEmailChallenge', () => {
    it('throws 404 when the factor does not exist', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(null);
      await expect(service.issueEmailChallenge('actor-1', 'factor-1', 'code')).rejects.toMatchObject({
        statusCode: 404,
        details: { factorId: 'not found' },
      });
    });

    it('throws 404 when the factor is not active', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor({ active: false }));
      await expect(service.issueEmailChallenge('actor-1', 'factor-1', 'code')).rejects.toMatchObject({
        statusCode: 404,
        details: { factorId: 'not found' },
      });
    });

    it('returns email, challengeId, code, expiresAt, issuedAt, and alreadyIssued=false for a code-based challenge', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      const result = await service.issueEmailChallenge('actor-1', 'factor-1', 'code');

      expect(result.email).toBe('user@example.com');
      expect(result.challengeId).toBeTruthy();
      expect(result.code).toBe('123456');
      expect(DateTime.isDateTime(result.expiresAt)).toBe(true);
      expect(DateTime.isDateTime(result.issuedAt)).toBe(true);
      expect(result.alreadyIssued).toBe(false);
    });

    it('caches the challenge payload under both the challenge id and the actor+factor+method slot key', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      await service.issueEmailChallenge('actor-1', 'factor-1', 'code');

      // Two cache.set calls: one for the payload, one for the actor_factor → id lookup
      expect(cache.set).toHaveBeenCalledTimes(2);
      const [firstCall, secondCall] = vi.mocked(cache.set).mock.calls;
      const [payloadKey, payloadJson] = firstCall!;
      expect(payloadKey).toMatch(/^email_factor_challenge_/);
      const payload = JSON.parse(payloadJson as string);
      expect(payload.actorId).toBe('actor-1');
      expect(payload.factorId).toBe('factor-1');
      expect(secondCall![0]).toBe('email_factor_challenge_actor-1_factor-1_code');
    });

    it('returns the existing pending challenge with alreadyIssued=true when one is cached', async () => {
      const payload = makeChallengePayload();
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());
      cache.get = vi.fn().mockResolvedValueOnce('chal-id-1').mockResolvedValueOnce(JSON.stringify(payload));

      const result = await service.issueEmailChallenge('actor-1', 'factor-1', 'code');

      expect(result.email).toBe('user@example.com');
      expect(result.challengeId).toBe('chal-id-1');
      expect(result.code).toBe('123456');
      expect(result.alreadyIssued).toBe(true);
      expect(result.expiresAt.toUnixInteger()).toBe(payload.expiresAt);
      expect(result.issuedAt.toUnixInteger()).toBe(payload.issuedAt);
      expect(cache.set).not.toHaveBeenCalled();
    });

    it('uses magic link for magiclink challenge method', async () => {
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      await service.issueEmailChallenge('actor-1', 'factor-1', 'magiclink');

      const [firstCall] = vi.mocked(cache.set).mock.calls;
      const payload = JSON.parse(firstCall![1] as string);
      expect(payload.verificationMethod).toBe('magiclink');
    });

    it('lets an OTP and a magic link challenge coexist for the same factor', async () => {
      const statefulCache = makeStatefulCache();
      service = new EmailFactorService(makeOptions(), repo, otpProvider, statefulCache, policyService);
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      const otp = await service.issueEmailChallenge('actor-1', 'factor-1', 'code');
      const magiclink = await service.issueEmailChallenge('actor-1', 'factor-1', 'magiclink');

      expect(otp.alreadyIssued).toBe(false);
      expect(magiclink.alreadyIssued).toBe(false);
      expect(magiclink.challengeId).not.toBe(otp.challengeId);
      expect(await statefulCache.get('email_factor_challenge_actor-1_factor-1_code')).toBe(otp.challengeId);
      expect(await statefulCache.get('email_factor_challenge_actor-1_factor-1_magiclink')).toBe(magiclink.challengeId);
    });

    it('answers alreadyIssued per method rather than per factor', async () => {
      const statefulCache = makeStatefulCache();
      service = new EmailFactorService(makeOptions(), repo, otpProvider, statefulCache, policyService);
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      const otp = await service.issueEmailChallenge('actor-1', 'factor-1', 'code');

      // A pending OTP must not make a magic link request look already-issued.
      const magiclink = await service.issueEmailChallenge('actor-1', 'factor-1', 'magiclink');
      expect(magiclink.alreadyIssued).toBe(false);

      // Re-requesting either method now hits that method's own slot.
      const otpAgain = await service.issueEmailChallenge('actor-1', 'factor-1', 'code');
      expect(otpAgain.alreadyIssued).toBe(true);
      expect(otpAgain.challengeId).toBe(otp.challengeId);
      expect(otpAgain.code).toBe(otp.code);

      const magiclinkAgain = await service.issueEmailChallenge('actor-1', 'factor-1', 'magiclink');
      expect(magiclinkAgain.alreadyIssued).toBe(true);
      expect(magiclinkAgain.challengeId).toBe(magiclink.challengeId);
      expect(magiclinkAgain.code).toBe(magiclink.code);
    });
  });

  describe('verifyEmailChallenge', () => {
    it('throws 404 when the challenge does not exist', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await expect(service.verifyEmailChallenge('missing-id', '123456')).rejects.toMatchObject({
        statusCode: 404,
        details: { challengeId: 'not found' },
      });
    });

    it('throws 401 when the factor has been deleted since the challenge was issued', async () => {
      const payload = makeChallengePayload({ verificationMethod: 'code' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.getFactor = vi.fn().mockResolvedValue(undefined);

      await expect(service.verifyEmailChallenge('chal-id-1', '123456')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('throws 401 when the factor has been deactivated since the challenge was issued', async () => {
      const payload = makeChallengePayload({ verificationMethod: 'code' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor({ active: false }));

      await expect(service.verifyEmailChallenge('chal-id-1', '123456')).rejects.toMatchObject({ statusCode: 401 });
    });

    it('throws 400 when the OTP code is invalid', async () => {
      const payload = makeChallengePayload({ verificationMethod: 'code' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());
      vi.mocked(otpProvider.validate).mockReturnValue(false);

      await expect(service.verifyEmailChallenge('chal-id-1', 'wrong')).rejects.toMatchObject({
        statusCode: 400,
        details: { code: 'invalid code' },
      });
    });

    it('throws 400 when the magic link token does not match', async () => {
      const payload = makeChallengePayload({ verificationMethod: 'magiclink', code: 'correct-token' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      await expect(service.verifyEmailChallenge('chal-id-1', 'wrong-token')).rejects.toMatchObject({
        statusCode: 400,
        details: { code: 'invalid magiclink' },
      });
    });

    it('returns the verified factor for a valid code challenge', async () => {
      const factor = makeEmailFactor();
      const payload = makeChallengePayload({ verificationMethod: 'code' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      cache.take = vi.fn().mockResolvedValue('taken');
      repo.getFactor = vi.fn().mockResolvedValue(factor);
      vi.mocked(otpProvider.validate).mockReturnValue(true);

      const result = await service.verifyEmailChallenge('chal-id-1', '123456');

      expect(result).toBe(factor);
    });

    it('returns the verified factor for a valid magic link', async () => {
      const factor = makeEmailFactor();
      const payload = makeChallengePayload({ verificationMethod: 'magiclink', code: 'the-magic-token' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      cache.take = vi.fn().mockResolvedValue('taken');
      repo.getFactor = vi.fn().mockResolvedValue(factor);

      const result = await service.verifyEmailChallenge('chal-id-1', 'the-magic-token');

      expect(result).toBe(factor);
    });

    it('deletes the cached challenge entries after a successful verification', async () => {
      const payload = makeChallengePayload({ verificationMethod: 'code' });
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(payload));
      cache.take = vi.fn().mockResolvedValue('taken');
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());
      vi.mocked(otpProvider.validate).mockReturnValue(true);

      await service.verifyEmailChallenge('chal-id-1', '123456');

      expect(cache.take).toHaveBeenCalledWith('email_factor_challenge_chal-id-1');
      expect(cache.delete).toHaveBeenCalledWith('email_factor_challenge_actor-1_factor-1_code');
    });

    it('counts a failed verification against the challenge and the factor', async () => {
      const payload = makeChallengePayload({ verificationMethod: 'code' });
      const statefulCache = makeStatefulCache({ 'email_factor_challenge_chal-id-1': JSON.stringify(payload) });
      service = new EmailFactorService(makeOptions(), repo, otpProvider, statefulCache, policyService);
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());
      vi.mocked(otpProvider.validate).mockReturnValue(false);

      await expect(service.verifyEmailChallenge('chal-id-1', 'wrong')).rejects.toMatchObject({ statusCode: 400 });

      expect(await statefulCache.get('email_factor_attempts_chal-id-1_1')).toBe('1');
      expect(await statefulCache.get('email_factor_attempts_actor-1_factor-1_1')).toBe('1');
      await expect(service.hasPendingChallenge('chal-id-1')).resolves.toBe(true);
    });

    it('locks out the challenge after the attempt budget is exhausted', async () => {
      const payload = makeChallengePayload({ verificationMethod: 'code' });
      const statefulCache = makeStatefulCache({ 'email_factor_challenge_chal-id-1': JSON.stringify(payload) });
      service = new EmailFactorService(makeOptions(5), repo, otpProvider, statefulCache, policyService);
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());
      vi.mocked(otpProvider.validate).mockReturnValue(false);

      // First 4 wrong guesses return an invalid-code 400.
      for (let i = 0; i < 4; i++) {
        await expect(service.verifyEmailChallenge('chal-id-1', 'wrong')).rejects.toMatchObject({ statusCode: 400 });
      }

      // The 5th guess exhausts the budget: lockout (429) and the challenge is invalidated.
      await expect(service.verifyEmailChallenge('chal-id-1', 'wrong')).rejects.toMatchObject({ statusCode: 429 });
      expect(await statefulCache.get('email_factor_challenge_chal-id-1')).toBeNull();

      // Once invalidated, even the correct code no longer verifies — the challenge is gone.
      vi.mocked(otpProvider.validate).mockReturnValue(true);
      await expect(service.verifyEmailChallenge('chal-id-1', '123456')).rejects.toMatchObject({ statusCode: 404 });
    });

    it('refuses a code-method challenge when the caller expects a magiclink', async () => {
      const payload = makeChallengePayload({ verificationMethod: 'code' });
      const statefulCache = makeStatefulCache({ 'email_factor_challenge_chal-id-1': JSON.stringify(payload) });
      service = new EmailFactorService(makeOptions(), repo, otpProvider, statefulCache, policyService);
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      await expect(service.verifyEmailChallenge('chal-id-1', '123456', 'magiclink')).rejects.toMatchObject({
        statusCode: 404,
        details: { challengeId: 'not found' },
      });

      // The mismatch is rejected before the factor lookup and the code check, so it costs
      // the caller nothing and reveals nothing: no attempt recorded, challenge still pending.
      expect(repo.getFactor).not.toHaveBeenCalled();
      expect(otpProvider.validate).not.toHaveBeenCalled();
      expect(statefulCache.update).not.toHaveBeenCalled();
      expect(await statefulCache.get('email_factor_challenge_chal-id-1')).not.toBeNull();
    });

    it('refuses a magiclink-method challenge when the caller expects a code', async () => {
      const payload = makeChallengePayload({ verificationMethod: 'magiclink', code: 'the-magic-token' });
      const statefulCache = makeStatefulCache({ 'email_factor_challenge_chal-id-1': JSON.stringify(payload) });
      service = new EmailFactorService(makeOptions(), repo, otpProvider, statefulCache, policyService);
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      await expect(service.verifyEmailChallenge('chal-id-1', 'the-magic-token', 'code')).rejects.toMatchObject({
        statusCode: 404,
        details: { challengeId: 'not found' },
      });

      expect(repo.getFactor).not.toHaveBeenCalled();
      expect(statefulCache.update).not.toHaveBeenCalled();
      expect(await statefulCache.get('email_factor_challenge_chal-id-1')).not.toBeNull();
    });

    it('accepts a matching expected method for both code and magiclink challenges', async () => {
      const factor = makeEmailFactor();
      repo.getFactor = vi.fn().mockResolvedValue(factor);
      vi.mocked(otpProvider.validate).mockReturnValue(true);

      cache.get = vi.fn().mockResolvedValue(JSON.stringify(makeChallengePayload({ verificationMethod: 'code' })));
      cache.take = vi.fn().mockResolvedValue('taken');
      expect(await service.verifyEmailChallenge('chal-id-1', '123456', 'code')).toBe(factor);

      cache.get = vi.fn().mockResolvedValue(JSON.stringify(makeChallengePayload({ verificationMethod: 'magiclink', code: 'the-magic-token' })));
      cache.take = vi.fn().mockResolvedValue('taken');
      expect(await service.verifyEmailChallenge('chal-id-1', 'the-magic-token', 'magiclink')).toBe(factor);
    });

    it('accepts a challenge of either method when no expected method is given', async () => {
      const factor = makeEmailFactor();
      repo.getFactor = vi.fn().mockResolvedValue(factor);
      vi.mocked(otpProvider.validate).mockReturnValue(true);

      cache.get = vi.fn().mockResolvedValue(JSON.stringify(makeChallengePayload({ verificationMethod: 'code' })));
      cache.take = vi.fn().mockResolvedValue('taken');
      expect(await service.verifyEmailChallenge('chal-id-1', '123456')).toBe(factor);

      cache.get = vi.fn().mockResolvedValue(JSON.stringify(makeChallengePayload({ verificationMethod: 'magiclink', code: 'the-magic-token' })));
      cache.take = vi.fn().mockResolvedValue('taken');
      expect(await service.verifyEmailChallenge('chal-id-1', 'the-magic-token')).toBe(factor);
    });

    it('verifies once when the correct code is submitted concurrently', async () => {
      const statefulCache = makeStatefulCache();
      service = new EmailFactorService(makeOptions(), repo, otpProvider, statefulCache, policyService);
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());
      vi.mocked(otpProvider.validate).mockReturnValue(true);

      const otp = await service.issueEmailChallenge('actor-1', 'factor-1', 'code');

      const outcomes = await Promise.allSettled([
        service.verifyEmailChallenge(otp.challengeId, otp.code, 'code'),
        service.verifyEmailChallenge(otp.challengeId, otp.code, 'code'),
      ]);

      expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.filter(outcome => outcome.status === 'rejected')).toEqual([
        expect.objectContaining({ reason: expect.objectContaining({ statusCode: 404 }) }),
      ]);
    });

    it("leaves the other method's slot intact after a successful verification", async () => {
      const statefulCache = makeStatefulCache();
      service = new EmailFactorService(makeOptions(), repo, otpProvider, statefulCache, policyService);
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());
      vi.mocked(otpProvider.validate).mockReturnValue(true);

      const otp = await service.issueEmailChallenge('actor-1', 'factor-1', 'code');
      const magiclink = await service.issueEmailChallenge('actor-1', 'factor-1', 'magiclink');

      await service.verifyEmailChallenge(otp.challengeId, otp.code, 'code');

      expect(await statefulCache.get('email_factor_challenge_actor-1_factor-1_code')).toBeNull();
      expect(await statefulCache.get('email_factor_challenge_actor-1_factor-1_magiclink')).toBe(magiclink.challengeId);

      // The surviving magic link is still redeemable, and still reported as pending.
      const reissued = await service.issueEmailChallenge('actor-1', 'factor-1', 'magiclink');
      expect(reissued.alreadyIssued).toBe(true);
      expect(reissued.challengeId).toBe(magiclink.challengeId);
    });

    it('clears only its own slot when a challenge is locked out', async () => {
      const statefulCache = makeStatefulCache();
      service = new EmailFactorService(makeOptions(5), repo, otpProvider, statefulCache, policyService);
      repo.getFactor = vi.fn().mockResolvedValue(makeEmailFactor());

      const otp = await service.issueEmailChallenge('actor-1', 'factor-1', 'code');
      const magiclink = await service.issueEmailChallenge('actor-1', 'factor-1', 'magiclink');

      vi.mocked(otpProvider.validate).mockReturnValue(false);
      for (let i = 0; i < 4; i++) {
        await expect(service.verifyEmailChallenge(otp.challengeId, 'wrong', 'code')).rejects.toMatchObject({ statusCode: 400 });
      }
      await expect(service.verifyEmailChallenge(otp.challengeId, 'wrong', 'code')).rejects.toMatchObject({ statusCode: 429 });

      expect(await statefulCache.get('email_factor_challenge_actor-1_factor-1_code')).toBeNull();
      expect(await statefulCache.get('email_factor_challenge_actor-1_factor-1_magiclink')).toBe(magiclink.challengeId);
      expect(await statefulCache.get(`email_factor_challenge_${magiclink.challengeId}`)).not.toBeNull();
    });
  });

  describe('hasPendingChallenge', () => {
    it('returns true when the challenge is cached', async () => {
      cache.get = vi.fn().mockResolvedValue(JSON.stringify(makeChallengePayload()));
      await expect(service.hasPendingChallenge('chal-id-1')).resolves.toBe(true);
    });

    it('returns false when the challenge is not cached', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await expect(service.hasPendingChallenge('missing-id')).resolves.toBe(false);
    });

    it('looks up under the challenge cache key namespace', async () => {
      cache.get = vi.fn().mockResolvedValue(null);
      await service.hasPendingChallenge('chal-id-1');
      expect(cache.get).toHaveBeenCalledWith('email_factor_challenge_chal-id-1');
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
      expect(cache.get).toHaveBeenCalledWith('email_factor_registration_reg-id-1');
    });
  });
});
