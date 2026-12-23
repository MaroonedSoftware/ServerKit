import { type Policy, type PolicyResult, type PolicyService } from '@maroonedsoftware/policies';
import { DateTime } from 'luxon';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailFactorService } from '../../src/factors/email/email.factor.service.js';
import type { PasswordFactorService } from '../../src/factors/password/password.factor.service.js';
import type { PhoneFactorService } from '../../src/factors/phone/phone.factor.service.js';
import type { RecoveryFactorService } from '../../src/factors/recovery/recovery.factor.service.js';
import { RecoveryAllowedPolicy, type RecoveryAllowedPolicyContext } from '../../src/policies/recovery.allowed.policy.js';
import { RecoveryChallengeService, RecoveryChallengeServiceOptions } from '../../src/recovery/recovery.challenge.service.js';
import { RecoveryOrchestrator } from '../../src/recovery/recovery.orchestrator.js';
import { RecoverySessionService, RecoverySessionServiceOptions } from '../../src/recovery/recovery.session.service.js';
import { MemoryCache } from '../memory.cache.js';

/** Full recovery through the default policy, rather than a policy double that always allows. */

const actorId = 'user-1';
const factor = { id: 'email-1', actorId, active: true, value: 'user@example.com' };

let verifyEmailChallenge: ReturnType<typeof vi.fn>;
let issueEmailChallenge: ReturnType<typeof vi.fn>;

const build = (policy: Policy<RecoveryAllowedPolicyContext> = new RecoveryAllowedPolicy()) => {
  const cache = new MemoryCache();
  issueEmailChallenge = vi.fn(async () => ({ email: factor.value, challengeId: 'sub-1', code: '123456', expiresAt: DateTime.utc() }));
  verifyEmailChallenge = vi.fn(async () => factor);
  const challenges = new RecoveryChallengeService(new RecoveryChallengeServiceOptions(), cache);
  const orchestrator = new RecoveryOrchestrator(
    challenges,
    new RecoverySessionService(new RecoverySessionServiceOptions(), cache),
    {
      check: (_name: string, context: RecoveryAllowedPolicyContext): Promise<PolicyResult> => policy.evaluate(context, { now: DateTime.utc() }),
    } as unknown as PolicyService,
    { listFactors: async () => [factor], issueEmailChallenge, verifyEmailChallenge } as unknown as EmailFactorService,
    { listFactors: async () => [] } as unknown as PhoneFactorService,
    {} as unknown as PasswordFactorService,
    { countRemainingCodes: async () => 5, verifyRecoveryCode: async () => ({ id: 'code-1' }) } as unknown as RecoveryFactorService,
  );
  return { orchestrator, challenges };
};

let orchestrator: RecoveryOrchestrator;
let challenges: RecoveryChallengeService;

beforeEach(() => {
  ({ orchestrator, challenges } = build());
});

describe('full recovery under the default policy', () => {
  it('offers only the recovery code', async () => {
    const { eligibleChannels } = await orchestrator.initiateRecovery({ actorId, reason: 'full_recovery' });
    expect(eligibleChannels).toEqual([{ channel: 'recoveryCode' }]);
  });

  it('cannot be started or completed with an email code', async () => {
    const { challengeId } = await orchestrator.initiateRecovery({ actorId, reason: 'full_recovery' });
    await expect(orchestrator.issueChannelChallenge(challengeId, { channel: 'email', methodId: factor.id })).rejects.toMatchObject({
      statusCode: 400,
    });

    // A challenge that lists email anyway, as one issued by an earlier release does.
    const legacy = await challenges.issue({
      actor: { kind: 'user', actorId },
      reason: 'full_recovery',
      eligibleChannels: [{ channel: 'email', methodId: factor.id }, { channel: 'recoveryCode' }],
    });
    await expect(orchestrator.issueChannelChallenge(legacy.challengeId, { channel: 'email', methodId: factor.id })).rejects.toMatchObject({
      statusCode: 403,
      details: { reason: 'full_recovery_requires_recovery_code' },
    });
    await challenges.attachChannelSelection(legacy.challengeId, { selectedChannel: 'email', channelChallengeId: 'sub-1' });
    await expect(
      orchestrator.verifyChannel(legacy.challengeId, { channel: 'email', channelChallengeId: 'sub-1', code: '123456' }),
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(issueEmailChallenge).not.toHaveBeenCalled();
    expect(verifyEmailChallenge).not.toHaveBeenCalled();
  });

  it('is granted for a recovery code', async () => {
    const { challengeId } = await orchestrator.initiateRecovery({ actorId, reason: 'full_recovery' });
    await expect(orchestrator.verifyChannel(challengeId, { channel: 'recoveryCode', code: 'AAAAA' })).resolves.toMatchObject({
      grantedActions: expect.arrayContaining(['fullRecovery']),
    });
  });

  it('accepts email once an app policy records an admin approval', async () => {
    class ApprovedPolicy extends RecoveryAllowedPolicy {
      override evaluate(...[context, envelope]: Parameters<RecoveryAllowedPolicy['evaluate']>) {
        return super.evaluate({ ...context, recoveryAdminApproved: true }, envelope);
      }
    }
    ({ orchestrator } = build(new ApprovedPolicy()));

    const { challengeId, eligibleChannels } = await orchestrator.initiateRecovery({ actorId, reason: 'full_recovery' });
    expect(eligibleChannels.map(item => item.channel)).toEqual(['email', 'recoveryCode']);
    await orchestrator.issueChannelChallenge(challengeId, { channel: 'email', methodId: factor.id });
    await expect(orchestrator.verifyChannel(challengeId, { channel: 'email', channelChallengeId: 'sub-1', code: '123456' })).resolves.toBeDefined();
  });
});

it('still resets a password by email', async () => {
  const { challengeId } = await orchestrator.initiateRecovery({ actorId, reason: 'password_reset' });
  await orchestrator.issueChannelChallenge(challengeId, { channel: 'email', methodId: factor.id });
  await expect(orchestrator.verifyChannel(challengeId, { channel: 'email', channelChallengeId: 'sub-1', code: '123456' })).resolves.toMatchObject({
    grantedActions: ['resetPassword'],
  });
});
