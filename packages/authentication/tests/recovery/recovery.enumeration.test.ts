import { httpError, unauthorizedError } from '@maroonedsoftware/errors';
import type { PolicyResult, PolicyService } from '@maroonedsoftware/policies';
import { DateTime } from 'luxon';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticationAuditEvent } from '../../src/audit/audit.event.js';
import { AuditRecorder } from '../../src/audit/audit.recorder.js';
import type { AuditSink } from '../../src/audit/audit.sink.js';
import type { EmailFactorService } from '../../src/factors/email/email.factor.service.js';
import type { PasswordFactorService } from '../../src/factors/password/password.factor.service.js';
import type { PhoneFactorService } from '../../src/factors/phone/phone.factor.service.js';
import type { RecoveryFactorService } from '../../src/factors/recovery/recovery.factor.service.js';
import { RecoveryAllowedPolicy, type RecoveryAllowedPolicyContext } from '../../src/policies/recovery.allowed.policy.js';
import { RecoveryChallengeService, RecoveryChallengeServiceOptions } from '../../src/recovery/recovery.challenge.service.js';
import { RecoveryOrchestrator } from '../../src/recovery/recovery.orchestrator.js';
import { RecoverySessionService, RecoverySessionServiceOptions } from '../../src/recovery/recovery.session.service.js';
import type { InitiateRecoveryInput, RecoveryChannelChallengeResponse, RecoveryProof, RecoveryReason } from '../../src/recovery/types.js';
import { MemoryCache } from '../memory.cache.js';

/** A flow started from an identifier answers the same way at every step, whether or not it belongs to an account. */

const actorId = 'user-1';
const email = { id: 'email-1', actorId, active: true, value: 'jordan@example.com' };
const work = { id: 'email-2', actorId, active: true, value: 'jordan@work.example' };
const phone = { id: 'phone-1', actorId, active: true, value: '+12025550123' };

let events: AuthenticationAuditEvent[];
let recoveryCodes: number;
let evaluate: (context: RecoveryAllowedPolicyContext) => Promise<PolicyResult>;
let verifyEmailChallenge: ReturnType<typeof vi.fn>;
let verifyRecoveryCode: ReturnType<typeof vi.fn>;
let issueEmailChallenge: ReturnType<typeof vi.fn>;
let issuePhoneChallenge: ReturnType<typeof vi.fn>;
let orchestrator: RecoveryOrchestrator;

const issued = (challengeId: string) => ({
  challengeId,
  code: '123456',
  expiresAt: DateTime.utc().plus({ minutes: 3 }),
  issuedAt: DateTime.utc(),
  alreadyIssued: false,
});

beforeEach(() => {
  events = [];
  recoveryCodes = 5;
  const policy = new RecoveryAllowedPolicy();
  evaluate = context => policy.evaluate(context, { now: DateTime.utc() });
  verifyEmailChallenge = vi.fn(async () => email);
  verifyRecoveryCode = vi.fn(async () => ({ id: 'code-1' }));
  issueEmailChallenge = vi.fn(async () => ({ ...issued('real-email-challenge'), email: email.value }));
  issuePhoneChallenge = vi.fn(async () => ({ ...issued('real-phone-challenge'), phone: phone.value }));

  const cache = new MemoryCache();
  orchestrator = new RecoveryOrchestrator(
    new RecoveryChallengeService(new RecoveryChallengeServiceOptions(), cache),
    new RecoverySessionService(new RecoverySessionServiceOptions(), cache),
    { check: (_name: string, context: RecoveryAllowedPolicyContext) => evaluate(context) } as unknown as PolicyService,
    {
      findFactor: async (value: string) => [email, work].find(factor => factor.value === value.trim().toLowerCase()),
      listFactors: async () => [work, email],
      issueEmailChallenge,
      verifyEmailChallenge,
    } as unknown as EmailFactorService,
    { listFactors: async () => [phone], issuePhoneChallenge } as unknown as PhoneFactorService,
    {} as unknown as PasswordFactorService,
    { countRemainingCodes: async () => recoveryCodes, verifyRecoveryCode } as unknown as RecoveryFactorService,
    undefined,
    undefined,
    new AuditRecorder({ record: (event: AuthenticationAuditEvent) => void events.push(event) } as unknown as AuditSink),
  );
});

const known = (reason: RecoveryReason): InitiateRecoveryInput => ({ identifier: { kind: 'email', value: 'jordan@example.com' }, reason });
const unknown = (reason: RecoveryReason): InitiateRecoveryInput => ({ identifier: { kind: 'email', value: 'jordan@example.org' }, reason });

/** Everything about a value but the random ids and the caller's own domain. */
const shape = (value: object) =>
  JSON.parse(
    JSON.stringify(value)
      .replace(/"(challengeId|methodId)":"[\w-]{36,43}"/g, '"$1":"<random>"')
      .replaceAll('example.org', 'example.com')
      .replace(/"\d{4}-\d\d-\d\dT[^"]+"/g, '"<time>"'),
  );

/** What a client is meant to see of an issued challenge. */
const forClient = (response: RecoveryChannelChallengeResponse) => ({
  channel: response.channel,
  expiresAt: response.expiresAt,
  ...(response.channel === 'recoveryCode' ? {} : { challengeId: response.challengeId }),
});

const start = async (input: InitiateRecoveryInput) => {
  const initiated = await orchestrator.initiateRecovery(input);
  const methodId = initiated.eligibleChannels.find(item => item.channel !== 'recoveryCode')?.methodId ?? '';
  return { ...initiated, methodId };
};

const refusal = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => undefined,
    (reason: { statusCode: number; details: unknown; headers?: unknown }) => reason,
  );
  return { statusCode: error?.statusCode, details: error?.details, headers: error?.headers };
};

describe('initiateRecovery from an identifier', () => {
  it.each(['password_reset', 'unlock', 'mfa_recovery', 'full_recovery'] as const)('answers alike for %s', async reason => {
    const [a, b] = [await orchestrator.initiateRecovery(known(reason)), await orchestrator.initiateRecovery(unknown(reason))];
    expect(shape(a)).toEqual(shape(b));
    expect(a.eligibleChannels).not.toEqual([]);
  });

  it('names only the identifier the caller typed, not the other factors on file', async () => {
    const { eligibleChannels } = await orchestrator.initiateRecovery({
      identifier: { kind: 'email', value: ' Jordan@Example.com ' },
      reason: 'password_reset',
    });
    expect(eligibleChannels).toEqual([{ channel: 'email', methodId: expect.any(String), label: 'j*****@example.com' }]);
  });

  it('gives a known account a new methodId each time, as it does an unknown one', async () => {
    const ids = [await start(known('password_reset')), await start(known('password_reset'))].map(item => item.methodId);
    expect(new Set([...ids, email.id]).size).toBe(3);
  });

  it('does not reveal an account the policy refuses, but records it', async () => {
    recoveryCodes = 0;
    const [a, b] = [await orchestrator.initiateRecovery(known('mfa_recovery')), await orchestrator.initiateRecovery(unknown('mfa_recovery'))];
    expect(shape(a)).toEqual(shape(b));
    expect(events[0]).toMatchObject({ type: 'recovery.policy_denied', actorId, data: { policyReason: 'mfa_recovery_not_authorised' } });
    expect(events[1]).toMatchObject({ type: 'recovery.initiated', actorId, data: { actorResolved: true, eligibleChannelCount: 0 } });
    expect(events[2]).toMatchObject({ type: 'recovery.initiated', data: { actorResolved: false, eligibleChannelCount: 0 } });

    const proof: RecoveryProof = { channel: 'recoveryCode', code: 'AAAAA' };
    expect(await refusal(orchestrator.verifyChannel(a.challengeId, proof))).toEqual(await refusal(orchestrator.verifyChannel(b.challengeId, proof)));
    expect(verifyRecoveryCode).not.toHaveBeenCalled();
  });

  it('refuses both when the policy switches the reason off for everyone', async () => {
    evaluate = async context => ({ allowed: false, reason: context.actor ? 'account_on_hold' : 'recovery_disabled' });
    const a = await refusal(orchestrator.initiateRecovery(known('password_reset')));
    expect(a).toMatchObject({ statusCode: 403, details: { reason: 'recovery_disabled' } });
    expect(await refusal(orchestrator.initiateRecovery(unknown('password_reset')))).toEqual(a);
  });

  it('resolves a phone number through the actorId the application passes with it', async () => {
    const identifier = { kind: 'phone', value: phone.value } as const;
    const mine = await start({ identifier, actorId, reason: 'password_reset' });
    const nobody = await start({ identifier, reason: 'password_reset' });
    expect(shape(mine)).toEqual(shape(nobody));
    expect(mine.eligibleChannels).toMatchObject([{ channel: 'phone', label: '•••• 23' }]);

    await orchestrator.issueChannelChallenge(mine.challengeId, { channel: 'phone', methodId: mine.methodId });
    expect(issuePhoneChallenge).toHaveBeenCalledWith(actorId, phone.id);
    const decoy = await orchestrator.issueChannelChallenge(nobody.challengeId, { channel: 'phone', methodId: nobody.methodId });
    expect(decoy).toMatchObject({ decoy: true, alreadyIssued: true, phoneNumber: phone.value });
    expect(issuePhoneChallenge).toHaveBeenCalledTimes(1);
  });

  it('treats an identifier that is not a factor of the given actor as unknown', async () => {
    const { challengeId, methodId } = await start({ ...unknown('password_reset'), actorId });
    await expect(orchestrator.issueChannelChallenge(challengeId, { channel: 'email', methodId })).resolves.toMatchObject({ decoy: true });
  });
});

describe('the steps after it', () => {
  const issue = async (input: InitiateRecoveryInput) => {
    const { challengeId, methodId } = await start(input);
    const response = await orchestrator.issueChannelChallenge(challengeId, { channel: 'email', methodId });
    if (response.channel !== 'email') throw new Error('expected an email challenge');
    return { challengeId, response };
  };

  it('issue a challenge that looks alike to the client, and mark a decoy for the server', async () => {
    const [a, b] = [await issue(known('password_reset')), await issue(unknown('password_reset'))];

    expect(shape(forClient(a.response))).toEqual(shape(forClient(b.response)));
    expect(a.response.challengeId).not.toBe('real-email-challenge');
    expect(a.response).toMatchObject({ emailAddress: email.value, code: '123456', alreadyIssued: false });
    expect(a.response.decoy).toBeUndefined();
    expect(b.response).toMatchObject({ emailAddress: 'jordan@example.org', alreadyIssued: true, decoy: true });
    expect(issueEmailChallenge).toHaveBeenCalledExactlyOnceWith(actorId, email.id, 'code');
  });

  it('expire with the recovery challenge, not with a sub-challenge only a known account has', async () => {
    const { challengeId, methodId, expiresAt } = await start(known('password_reset'));
    const response = await orchestrator.issueChannelChallenge(challengeId, { channel: 'email', methodId });
    expect(response.expiresAt.toUnixInteger()).toBe(expiresAt.toUnixInteger());
  });

  it.each([
    ['a wrong code', httpError(400).withDetails({ code: 'invalid code' })],
    ['a deactivated factor', unauthorizedError('Bearer error="invalid_factor"')],
    ['a spent sub-challenge', httpError(404).withDetails({ challengeId: 'not found' })],
    ['too many attempts', httpError(429).withDetails({ code: 'too many attempts' })],
  ])('refuse %s as they refuse any proof for an unknown identifier', async (_name, error) => {
    verifyEmailChallenge.mockRejectedValue(error);
    const verify = async (input: InitiateRecoveryInput) => {
      const { challengeId, response } = await issue(input);
      return refusal(orchestrator.verifyChannel(challengeId, { channel: 'email', channelChallengeId: response.challengeId, code: '000000' }));
    };

    const a = await verify(known('password_reset'));
    expect(a).toMatchObject({ statusCode: 400, details: { code: 'not accepted' } });
    expect(await verify(unknown('password_reset'))).toEqual(a);
  });

  it.each([
    ['the wrong channel', { channel: 'phone', channelChallengeId: 'x', code: '1' }],
    ['another sub-challenge', { channel: 'email', channelChallengeId: 'x', code: '1' }],
  ] as const)('refuse %s alike, and record the decoy as having no actor', async (_name, proof) => {
    const [a, b] = [await issue(known('password_reset')), await issue(unknown('password_reset'))];
    expect(await refusal(orchestrator.verifyChannel(a.challengeId, proof))).toEqual(await refusal(orchestrator.verifyChannel(b.challengeId, proof)));
    expect(events.at(-1)).toMatchObject({ type: 'recovery.channel.rejected', data: { reason: 'no_actor' } });
  });

  it('refuse a wrong recovery code alike', async () => {
    verifyRecoveryCode.mockRejectedValue(unauthorizedError('Bearer error="invalid_credentials"'));
    const verify = async (input: InitiateRecoveryInput) => {
      const { challengeId } = await orchestrator.initiateRecovery(input);
      await orchestrator.issueChannelChallenge(challengeId, { channel: 'recoveryCode' });
      return refusal(orchestrator.verifyChannel(challengeId, { channel: 'recoveryCode', code: 'AAAAA' }));
    };
    expect(await verify(known('mfa_recovery'))).toEqual(await verify(unknown('mfa_recovery')));
    expect(verifyRecoveryCode).toHaveBeenCalledTimes(1);
  });

  it('let an outage through as what it is', async () => {
    const outage = new Error('cache is down');
    verifyEmailChallenge.mockRejectedValue(outage);
    const { challengeId, response } = await issue(known('password_reset'));
    await expect(
      orchestrator.verifyChannel(challengeId, { channel: 'email', channelChallengeId: response.challengeId, code: '123456' }),
    ).rejects.toBe(outage);
  });

  it('recover a known account through the stand-in ids', async () => {
    const { challengeId, response } = await issue(known('password_reset'));
    const proof = { channel: 'email', channelChallengeId: response.challengeId, code: '123456' } as const;
    await expect(orchestrator.verifyChannel(challengeId, proof)).resolves.toMatchObject({ grantedActions: ['resetPassword'] });
    expect(verifyEmailChallenge).toHaveBeenCalledWith('real-email-challenge', '123456', undefined);
    expect(events.at(-1)).toMatchObject({ type: 'recovery.channel.verified', actorId, data: { methodId: email.id } });
  });
});
