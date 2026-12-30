import crypto from 'node:crypto';
import { Injectable } from 'injectkit';
import { DateTime } from 'luxon';
import { IsHttpError, httpError } from '@maroonedsoftware/errors';
import { isPolicyResultDenied, PolicyService } from '@maroonedsoftware/policies';
import { EmailFactorService } from '../factors/email/email.factor.service.js';
import { PhoneFactorService } from '../factors/phone/phone.factor.service.js';
import { PasswordFactorService } from '../factors/password/password.factor.service.js';
import { RecoveryFactorService } from '../factors/recovery/recovery.factor.service.js';
import { TargetActor } from '../mfa/types.js';
import { AuthenticationSessionService } from '../authentication.session.service.js';
import { maskEmail, maskPhone } from '../helpers.js';
import { AuditRecorder } from '../audit/audit.recorder.js';
import type { RecoveryRejectionReason } from '../audit/recovery.audit.event.js';
import { RecoveryChallengeService } from './recovery.challenge.service.js';
import { RecoverySessionService } from './recovery.session.service.js';
import {
  CompleteRecoveryResult,
  InitiateRecoveryInput,
  InitiateRecoveryResult,
  RecoveryAction,
  RecoveryActionKind,
  RecoveryChallengeChannel,
  RecoveryChallengePayload,
  RecoveryChannel,
  RecoveryChannelChallengeRequest,
  RecoveryChannelChallengeResponse,
  RecoveryEligibleChannel,
  RecoveryIdentifier,
  RecoveryProof,
  RecoveryReason,
  VerifyChannelResult,
} from './types.js';

/**
 * Action kinds granted by each {@link RecoveryReason} once a channel has been
 * verified. The orchestrator stamps these on the recovery session at
 * {@link RecoveryOrchestrator.verifyChannel} time, and
 * {@link RecoveryOrchestrator.completeRecovery} enforces them without
 * re-consulting policy. They are alternatives: a session performs one of them.
 */
const grantedActionsByReason: Record<RecoveryReason, RecoveryActionKind[]> = {
  password_reset: ['resetPassword'],
  mfa_recovery: ['rebindMfaFactor'],
  unlock: ['unlockAccount'],
  full_recovery: ['fullRecovery', 'resetPassword', 'rebindMfaFactor'],
};

/** What a new challenge offers. `actor` is absent for a decoy. */
interface RecoveryOffer {
  actor?: TargetActor;
  eligibleChannels: RecoveryChallengeChannel[];
}

/** A cached channel as a client may see it. */
const publicChannel = ({ channel, methodId, label }: RecoveryChallengeChannel): RecoveryEligibleChannel => ({
  channel,
  ...(methodId === undefined ? {} : { methodId }),
  ...(label === undefined ? {} : { label }),
});

/** The one refusal of a proof in a flow started from an identifier, so that it says nothing about the account. */
const proofRefused = () => httpError(400).withDetails({ code: 'not accepted' });

/** A cached channel under its real factor id, as the policy sees it. */
const factorChannel = (channel: RecoveryChallengeChannel): RecoveryEligibleChannel =>
  publicChannel(channel.factorId === undefined ? channel : { ...channel, methodId: channel.factorId });

/**
 * Hooks the orchestrator can invoke at completion time. Optional escape hatches
 * for the consuming app — none of the package's bundled services use them.
 */
export interface RecoveryOrchestratorHooks {
  /** Called after a successful `unlockAccount` action. Use to clear additional rate limiters or unlock other subsystems. */
  onUnlock?: (actorId: string) => Promise<void>;
  /** Called after a successful `fullRecovery` action to apply the caller-supplied identity proof. */
  onFullRecovery?: (input: { actorId: string; identityProof: unknown }) => Promise<void>;
  /**
   * Called when the orchestrator needs to bind a fresh MFA factor. The caller knows the factor setup format; the orchestrator hands off.
   * Required to complete a `rebindMfaFactor` action: without it, that action fails with a 501.
   */
  onRebindMfaFactor?: (input: { actorId: string; method: 'phone' | 'email' | 'authenticator' | 'fido'; methodId?: string }) => Promise<void>;
}

/**
 * Wraps {@link RecoveryOrchestratorHooks} for injection. Register a subclass
 * in your DI container to supply the actual hook implementations; the default
 * provider's `hooks` is empty, so the orchestrator no-ops on `onUnlock` and
 * `onFullRecovery` and refuses `rebindMfaFactor`, which only a hook can perform.
 */
@Injectable()
export class RecoveryOrchestratorHooksProvider {
  constructor(public readonly hooks: RecoveryOrchestratorHooks = {}) {}
}

/**
 * Coordinates account recovery as a pure state machine. Parallel to
 * {@link MfaOrchestrator}: returns structured data and lets the consuming app
 * shape wire responses, deliver out-of-band codes, and mint authentication
 * sessions after recovery completes.
 *
 * State machine:
 *
 * 1. {@link initiateRecovery} — resolve the actor, consult
 *    `'auth.recovery.allowed'`, stash a parent challenge with the eligible channels.
 *    Started from an identifier, every step answers the same way whether or not
 *    an account is behind it, so the caller cannot probe for account existence.
 * 2. {@link issueChannelChallenge} — the caller picks a channel; the
 *    orchestrator dispatches to the matching factor service for OTP issuance
 *    (email / phone) or returns a stub for recovery-code redemption. The
 *    sub-challenge id is stitched onto the parent challenge.
 * 3. {@link verifyChannel} — the caller submits the channel proof; the
 *    orchestrator verifies through the factor service, redeems the parent
 *    challenge, mints a recovery session whose `grantedActions` is derived
 *    from `reason`.
 * 4. {@link completeRecovery} — the caller submits an action consistent with
 *    `grantedActions`. The orchestrator redeems the recovery session and
 *    dispatches to the relevant factor service (or hook).
 *
 * When an {@link AuthenticationSessionService} is supplied, `resetPassword`,
 * `rebindMfaFactor`, and `fullRecovery` revoke the actor's existing authentication sessions (reason
 * `'recovery'`) so tokens minted before the recovery stop working. Construct the
 * orchestrator without one and that step is the caller's responsibility.
 */
@Injectable()
export class RecoveryOrchestrator {
  constructor(
    private readonly challengeService: RecoveryChallengeService,
    private readonly sessionService: RecoverySessionService,
    private readonly policyService: PolicyService,
    private readonly emailFactorService: EmailFactorService,
    private readonly phoneFactorService: PhoneFactorService,
    private readonly passwordFactorService: PasswordFactorService,
    private readonly recoveryFactorService: RecoveryFactorService,
    private readonly hooksProvider: RecoveryOrchestratorHooksProvider = new RecoveryOrchestratorHooksProvider(),
    /**
     * Used to revoke the actor's existing authentication sessions after a
     * `resetPassword`, `rebindMfaFactor`, or `fullRecovery`. Optional so the orchestrator can still be
     * constructed standalone; bind it in DI (as any app using sessions already does)
     * and the revocation happens by default.
     */
    private readonly authenticationSessionService?: AuthenticationSessionService,
    /** Records recovery progress and the credential changes it authorises. Defaulted, so audit is opt-in. */
    private readonly audit: AuditRecorder = new AuditRecorder(),
  ) {}

  /** Record a refused channel proof. */
  private async auditRejected(challengeId: string, reason: RecoveryRejectionReason, actorId?: string, channel?: RecoveryChannel) {
    await this.audit.record({
      type: 'recovery.channel.rejected',
      category: 'recovery',
      outcome: 'failure',
      ...(actorId === undefined ? {} : { actorId }),
      data: { challengeId, reason, ...(channel === undefined ? {} : { channel }) },
    });
  }

  /**
   * Resolve `input` to an actor when possible. Returns `undefined` when no
   * actor can be located — {@link initiateRecovery} deliberately answers as if
   * one had been, to avoid leaking which identifiers exist.
   */
  private async resolveActor<K extends string>(input: InitiateRecoveryInput<K>): Promise<TargetActor<K> | undefined> {
    if (input.actorId) {
      return { kind: (input.actorKind ?? 'user') as K, actorId: input.actorId };
    }
    if (input.identifier?.kind === 'email') {
      const factor = await this.emailFactorService.findFactor(input.identifier.value);
      if (factor) {
        return { kind: (input.actorKind ?? 'user') as K, actorId: factor.actorId };
      }
    }
    // Phone-by-identifier is intentionally not resolved by this package — phone
    // numbers are not guaranteed globally unique in the framework's data model,
    // and the consuming app is the right place to decide the resolution rule.
    // Pre-resolve the actor and pass its `actorId` along with the identifier when
    // initiating phone recovery.
    return undefined;
  }

  /**
   * Compute eligible channels for an actor and reason from the factors on file.
   *
   * Labels are masked: `initiateRecovery` is reachable pre-authentication, so a
   * caller who knows an email address must not be handed that account's other
   * contact details in full. The unmasked recipient is returned only by
   * {@link issueChannelChallenge}, which is bound to a selected channel.
   *
   * @param only - Leave out every email and phone factor but this one.
   */
  private async eligibleChannelsFor(actor: TargetActor, reason: RecoveryReason, only?: RecoveryIdentifier): Promise<RecoveryEligibleChannel[]> {
    const channels: RecoveryEligibleChannel[] = [];

    const emails = only?.kind === 'phone' ? [] : await this.emailFactorService.listFactors(actor.actorId, true);
    for (const email of emails) {
      if (only && email.value.trim().toLowerCase() !== only.value) continue;
      channels.push({ channel: 'email', methodId: email.id, label: maskEmail(email.value) });
    }

    const phones = only?.kind === 'email' ? [] : await this.phoneFactorService.listFactors(actor.actorId, true);
    for (const phone of phones) {
      if (only && phone.value !== only.value) continue;
      channels.push({ channel: 'phone', methodId: phone.id, label: maskPhone(phone.value) });
    }

    if (reason === 'mfa_recovery' || reason === 'full_recovery') {
      const codeCount = await this.recoveryFactorService.countRemainingCodes(actor.actorId);
      if (codeCount > 0) {
        channels.push({ channel: 'recoveryCode' });
      }
    }

    if (reason === 'password_reset') {
      // Password reset must not be initiated through a recovery-code channel —
      // codes are reserved for situations where the primary factor is lost.
      return channels.filter(c => c.channel !== 'recoveryCode');
    }

    return channels;
  }

  private async checkPolicy(
    actor: TargetActor | undefined,
    reason: RecoveryReason,
    eligibleChannels: RecoveryEligibleChannel[],
    channel?: RecoveryChannel,
  ) {
    return await this.policyService.check('auth.recovery.allowed', {
      actor,
      reason,
      eligibleChannels,
      ...(channel === undefined ? {} : { channel }),
    });
  }

  private async auditDenied(actor: TargetActor | undefined, reason: RecoveryReason, policyReason?: string) {
    await this.audit.record({
      type: 'recovery.policy_denied',
      category: 'recovery',
      outcome: 'failure',
      ...(actor === undefined ? {} : { actorId: actor.actorId }),
      data: { reason, ...(policyReason === undefined ? {} : { policyReason }) },
    });
  }

  /** Consult the policy at one step of the flow, recording and refusing a denial with a 403. */
  private async assertAllowed(
    actor: TargetActor | undefined,
    reason: RecoveryReason,
    eligibleChannels: RecoveryEligibleChannel[],
    channel?: RecoveryChannel,
  ) {
    const policyResult = await this.checkPolicy(actor, reason, eligibleChannels, channel);
    if (!isPolicyResultDenied(policyResult)) return;
    await this.auditDenied(actor, reason, policyResult.reason);
    throw httpError(403)
      .withDetails({ reason: policyResult.reason })
      .withInternalDetails(policyResult.details ?? {});
  }

  /** The candidates the policy will accept, so a client is not offered one it cannot use. */
  private async acceptedChannels<C extends RecoveryEligibleChannel>(
    actor: TargetActor | undefined,
    reason: RecoveryReason,
    eligibleChannels: RecoveryEligibleChannel[],
    candidates: C[],
  ): Promise<C[]> {
    const accepted: C[] = [];
    for (const candidate of candidates) {
      const result = await this.checkPolicy(actor, reason, eligibleChannels, candidate.channel);
      if (!isPolicyResultDenied(result)) accepted.push(candidate);
    }
    return accepted;
  }

  /** The channels of an actor the caller has already identified: all of them, and an open refusal when there is none. */
  private async offerToActor(actor: TargetActor | undefined, reason: RecoveryReason): Promise<RecoveryOffer> {
    const eligibleChannels = actor ? await this.eligibleChannelsFor(actor, reason) : [];
    await this.assertAllowed(actor, reason, eligibleChannels);
    return { actor, eligibleChannels: await this.acceptedChannels(actor, reason, eligibleChannels, eligibleChannels) };
  }

  /**
   * The channels for an identifier an unauthenticated caller typed. What is offered is
   * worked out from the identifier and the reason, never from the account: the named
   * address or number, and the recovery code for the reasons that take one. Any cause
   * for not serving a known account (the policy refuses it, or the identifier is not one
   * of its active factors) leaves the actor out, which makes the challenge a decoy.
   */
  private async offerToIdentifier(identifier: RecoveryIdentifier, reason: RecoveryReason, resolved: TargetActor | undefined): Promise<RecoveryOffer> {
    const { kind } = identifier;
    const recipient = kind === 'email' ? identifier.value.trim().toLowerCase() : identifier.value.trim();
    const mirror: RecoveryChallengeChannel = {
      channel: kind,
      methodId: crypto.randomUUID(),
      label: kind === 'email' ? maskEmail(recipient) : maskPhone(recipient),
      recipient,
    };
    const takesRecoveryCode = reason === 'mfa_recovery' || reason === 'full_recovery';
    const offered: RecoveryChallengeChannel[] = [mirror, ...(takesRecoveryCode ? [{ channel: 'recoveryCode' as const }] : [])];

    let actor: TargetActor | undefined;
    let onFile: RecoveryEligibleChannel[] = [];
    let denied = false;
    if (resolved) {
      onFile = await this.eligibleChannelsFor(resolved, reason, { kind, value: recipient });
      mirror.factorId = onFile.find(c => c.channel === kind)?.methodId;
      const result = await this.checkPolicy(resolved, reason, onFile);
      denied = isPolicyResultDenied(result);
      if (isPolicyResultDenied(result)) await this.auditDenied(resolved, reason, result.reason);
      if (!denied && mirror.factorId !== undefined) actor = resolved;
    }

    // A refusal may only depend on what is refused to everyone.
    const anonymous = await this.checkPolicy(undefined, reason, []);
    if (isPolicyResultDenied(anonymous)) {
      if (!denied) await this.auditDenied(resolved, reason, anonymous.reason);
      throw httpError(403)
        .withDetails({ reason: anonymous.reason })
        .withInternalDetails(anonymous.details ?? {});
    }

    return { actor, eligibleChannels: await this.acceptedChannels(actor, reason, actor ? onFile : offered.map(publicChannel), offered) };
  }

  /**
   * Begin a recovery flow.
   *
   * Started from an `identifier`, the response has the same shape whether or not it
   * belongs to an account, so a caller cannot use it to enumerate accounts: one channel
   * that mirrors the identifier, under an opaque `methodId`, plus `recoveryCode` for the
   * reasons that take one, less what the policy refuses. For an identifier that cannot
   * recover an account the challenge is a decoy, and the later steps answer it as they
   * answer a wrong code.
   *
   * Started from an `actorId` alone, it returns every channel on file, so use that only
   * for a caller already known to be the actor.
   *
   * @throws HTTP 403 when the `'auth.recovery.allowed'` policy denies. With an `identifier`,
   *   only when it also denies the reason without an actor.
   */
  async initiateRecovery<K extends string = string>(input: InitiateRecoveryInput<K>): Promise<InitiateRecoveryResult> {
    const resolved = await this.resolveActor(input);
    const { actor, eligibleChannels } = input.identifier
      ? await this.offerToIdentifier(input.identifier, input.reason, resolved)
      : await this.offerToActor(resolved, input.reason);

    const challenge = await this.challengeService.issue({
      actor,
      reason: input.reason,
      eligibleChannels,
      ...(input.identifier ? { channelChallengeAlias: crypto.randomBytes(32).toString('base64url') } : {}),
    });

    // `actorResolved: false` is a probe: the package still issues a challenge for
    // an unknown identifier so a caller cannot enumerate accounts, which means a
    // run of these is someone testing addresses. Alert on the rate.
    await this.audit.record({
      type: 'recovery.initiated',
      category: 'recovery',
      outcome: 'success',
      ...(resolved === undefined ? {} : { actorId: resolved.actorId }),
      data: {
        challengeId: challenge.challengeId,
        reason: input.reason,
        // Of the account, not of the response: a decoy has none that work.
        eligibleChannelCount: actor === undefined ? 0 : eligibleChannels.length,
        actorResolved: resolved !== undefined,
      },
    });

    return {
      challengeId: challenge.challengeId,
      eligibleChannels: eligibleChannels.map(publicChannel),
      expiresAt: challenge.expiresAt,
    };
  }

  /**
   * Issue a per-channel sub-challenge against the recovery challenge.
   *
   * For `email` / `phone` channels, delegates to the matching factor service's
   * `issue*Challenge` method; the response carries the OTP code and recipient
   * for the consumer to deliver out-of-band. For `recoveryCode`, no
   * sub-challenge is issued — the code itself is the proof — and the response
   * simply confirms the challenge is open.
   *
   * For a decoy (see {@link initiateRecovery}) the response looks the same, with
   * `alreadyIssued: true` and `decoy: true` so that nothing is delivered. When the flow
   * was started from an identifier, `challengeId` is an opaque stand-in and `expiresAt`
   * is that of the recovery challenge, for known and unknown identifiers alike.
   *
   * @throws HTTP 404 when the recovery challenge has expired or does not exist.
   * @throws HTTP 400 when the selected channel is not on the eligible list.
   */
  async issueChannelChallenge(challengeId: string, request: RecoveryChannelChallengeRequest): Promise<RecoveryChannelChallengeResponse> {
    const challenge = await this.challengeService.peek(challengeId);
    if (!challenge) {
      throw httpError(404).withDetails({ challengeId: 'not found' });
    }
    const { actor, channelChallengeAlias: alias } = challenge;
    if (!actor && !alias) {
      throw httpError(400).withDetails({ challengeId: 'no actor resolved for this challenge' });
    }

    const eligible = challenge.eligibleChannels.find(c => {
      if (c.channel !== request.channel) return false;
      if (request.channel === 'recoveryCode') return true;
      return c.methodId === request.methodId;
    });
    if (!eligible) {
      await this.auditRejected(challengeId, actor ? 'factor_not_eligible' : 'no_actor', actor?.actorId, request.channel);
      throw httpError(400).withDetails({ channel: 'not eligible for this challenge' });
    }

    await this.assertAllowed(actor, challenge.reason, challenge.eligibleChannels.map(factorChannel), request.channel);

    if (!actor) {
      return await this.issueDecoy(challenge, request, eligible.recipient ?? '');
    }

    const { actorId } = actor;
    const factorId = eligible.factorId ?? eligible.methodId ?? '';

    // Recorded before dispatch, and never carrying the code the response holds.
    await this.audit.record({
      type: 'recovery.channel.issued',
      category: 'recovery',
      outcome: 'success',
      actorId,
      data: { challengeId, channel: request.channel, ...(factorId ? { methodId: factorId } : {}) },
    });

    switch (request.channel) {
      case 'email': {
        const issueMethod = request.issueMethod ?? 'code';
        const result = await this.emailFactorService.issueEmailChallenge(actorId, factorId, issueMethod);
        await this.challengeService.attachChannelSelection(challengeId, { selectedChannel: 'email', channelChallengeId: result.challengeId });
        return {
          channel: 'email',
          challengeId: alias ?? result.challengeId,
          expiresAt: alias ? challenge.expiresAt : result.expiresAt,
          alreadyIssued: result.alreadyIssued,
          issueMethod,
          emailAddress: result.email,
          code: result.code,
        };
      }
      case 'phone': {
        const result = await this.phoneFactorService.issuePhoneChallenge(actorId, factorId);
        await this.challengeService.attachChannelSelection(challengeId, { selectedChannel: 'phone', channelChallengeId: result.challengeId });
        return {
          channel: 'phone',
          challengeId: alias ?? result.challengeId,
          expiresAt: alias ? challenge.expiresAt : result.expiresAt,
          alreadyIssued: result.alreadyIssued,
          phoneNumber: result.phone,
          code: result.code,
        };
      }
      case 'recoveryCode': {
        await this.challengeService.attachChannelSelection(challengeId, { selectedChannel: 'recoveryCode' });
        return { channel: 'recoveryCode', expiresAt: challenge.expiresAt };
      }
    }
  }

  /** Answer a channel request on a decoy as a real one is answered, with nothing to deliver. */
  private async issueDecoy(
    challenge: RecoveryChallengePayload,
    request: RecoveryChannelChallengeRequest,
    recipient: string,
  ): Promise<RecoveryChannelChallengeResponse> {
    const { challengeId, expiresAt } = challenge;
    const alias = challenge.channelChallengeAlias ?? '';
    await this.auditRejected(challengeId, 'no_actor', undefined, request.channel);
    await this.challengeService.attachChannelSelection(challengeId, {
      selectedChannel: request.channel,
      ...(request.channel === 'recoveryCode' ? {} : { channelChallengeId: alias }),
    });

    if (request.channel === 'recoveryCode') return { channel: 'recoveryCode', expiresAt };
    const answer = { challengeId: alias, expiresAt, alreadyIssued: true, code: crypto.randomBytes(32).toString('base64url'), decoy: true as const };
    return request.channel === 'email'
      ? { channel: 'email', ...answer, issueMethod: request.issueMethod ?? 'code', emailAddress: recipient }
      : { channel: 'phone', ...answer, phoneNumber: recipient };
  }

  /**
   * Verify the proof for a per-channel sub-challenge. On success the parent
   * recovery challenge is redeemed (single-use) and a recovery session is
   * minted whose `grantedActions` are derived from the original `reason`.
   *
   * The proof is bound to the parent challenge two ways: for `email` / `phone` the
   * `channelChallengeId` must be the one {@link issueChannelChallenge} stitched on, and
   * the factor the proof resolves to must appear in the challenge's `eligibleChannels`.
   * Both are required so a sub-challenge issued against another account cannot be
   * redeemed here.
   *
   * When the flow was started from an identifier, every refused proof is the same 400,
   * whichever way it failed and whether or not the account exists. The factor service's own
   * answer (a 401, a 404, a 429 after too many attempts) is kept as the error's `cause`.
   *
   * @throws HTTP 403 when the `'auth.recovery.allowed'` policy denies the proof's channel for this reason.
   * @throws HTTP 404 when the recovery challenge has expired, does not exist, or was redeemed by a concurrent call, or when an
   *   email proof carries an `issueMethod` the underlying channel challenge was not issued under.
   * @throws HTTP 400 when the proof's channel doesn't match the selected channel, when the
   *   proof's `channelChallengeId` is not the one this challenge issued, or when the verified
   *   factor is not on the challenge's eligible list.
   * @throws Whatever the per-factor `verify*` call throws when the proof is invalid, for a flow started from an `actorId`.
   */
  async verifyChannel<K extends string = string>(challengeId: string, proof: RecoveryProof): Promise<VerifyChannelResult> {
    const challenge = await this.challengeService.peek(challengeId);
    if (!challenge) {
      await this.auditRejected(challengeId, 'challenge_not_found', undefined, proof.channel);
      throw httpError(404).withDetails({ challengeId: 'not found' });
    }
    const { actor, channelChallengeAlias: alias } = challenge;
    if (!actor && !alias) {
      await this.auditRejected(challengeId, 'no_actor', undefined, proof.channel);
      throw httpError(400).withDetails({ challengeId: 'no actor resolved for this challenge' });
    }
    // A decoy goes through the same checks, but only its being one is worth recording.
    const reject = (reason: RecoveryRejectionReason, channel: RecoveryChannel = proof.channel) =>
      this.auditRejected(challengeId, actor ? reason : 'no_actor', actor?.actorId, channel);

    if (challenge.selectedChannel && challenge.selectedChannel !== proof.channel) {
      await reject('channel_mismatch');
      throw httpError(400).withDetails({ channel: 'does not match the selected channel' });
    }

    // The proof must name the very sub-challenge this recovery challenge issued.
    // Without this gate, a sub-challenge issued against the attacker's own email or
    // phone factor could be redeemed against a parent challenge bound to a different
    // actor, minting that actor's recovery session.
    if (proof.channel !== 'recoveryCode') {
      if (!challenge.channelChallengeId) {
        await reject('sub_challenge_mismatch');
        throw httpError(400).withDetails({ channelChallengeId: 'no channel challenge has been issued for this recovery challenge' });
      }
      if (proof.channelChallengeId !== (alias ?? challenge.channelChallengeId)) {
        // A proof issued against one account presented on another's challenge.
        // No legitimate client does this: alert on it.
        await reject('sub_challenge_mismatch');
        throw httpError(400).withDetails({ channelChallengeId: 'does not match the issued channel challenge' });
      }
    }

    // Before the proof is checked, so a refused channel does not spend a code.
    await this.assertAllowed(actor, challenge.reason, challenge.eligibleChannels.map(factorChannel), proof.channel);

    if (!actor) {
      await reject('no_actor');
      throw proofRefused();
    }

    let verifiedVia: { channel: RecoveryChannel; methodId?: string };
    try {
      // The alias was checked above; the factor service knows the sub-challenge by its own id.
      verifiedVia = await this.verifyProof(
        actor.actorId,
        proof.channel === 'recoveryCode' ? proof : { ...proof, channelChallengeId: challenge.channelChallengeId ?? '' },
      );
    } catch (error) {
      // An outage is not a verdict on the proof, so it stays what it is.
      if (alias && IsHttpError(error) && error.statusCode < 500) throw proofRefused().withCause(error);
      throw error;
    }

    // Defence in depth, mirroring `MfaOrchestrator.completeMfa`: the factor the proof
    // resolved to has to be one this challenge listed as eligible for its own actor.
    const matchesEligible = challenge.eligibleChannels.some(
      c => c.channel === verifiedVia.channel && (c.channel === 'recoveryCode' || (c.factorId ?? c.methodId) === verifiedVia.methodId),
    );
    if (!matchesEligible) {
      await reject('factor_not_eligible', verifiedVia.channel);
      throw httpError(400).withDetails({ channel: 'not eligible for this challenge' });
    }

    // The redeem is the arbiter: of two concurrent valid proofs, only one mints a session.
    if (!(await this.challengeService.redeem(challengeId))) {
      await reject('challenge_not_found', verifiedVia.channel);
      throw httpError(404).withDetails({ challengeId: 'not found' });
    }

    const grantedActions = grantedActionsByReason[challenge.reason];

    const session = await this.sessionService.issue({
      actor: actor as TargetActor<K>,
      reason: challenge.reason,
      verifiedVia,
      grantedActions,
    });

    // The out-of-band privilege grant: this is the moment someone gets the right
    // to change a credential without the factor they lost.
    await this.audit.record({
      type: 'recovery.channel.verified',
      category: 'privilege',
      outcome: 'success',
      actorId: actor.actorId,
      data: {
        challengeId,
        channel: verifiedVia.channel,
        ...(verifiedVia.methodId === undefined ? {} : { methodId: verifiedVia.methodId }),
        grantedActions: [...grantedActions],
      },
    });

    return {
      recoverySessionToken: session.recoverySessionToken,
      expiresAt: session.expiresAt,
      grantedActions,
    };
  }

  private async verifyProof(actorId: string, proof: RecoveryProof): Promise<{ channel: RecoveryChannel; methodId?: string }> {
    switch (proof.channel) {
      case 'email': {
        const factor = await this.emailFactorService.verifyEmailChallenge(proof.channelChallengeId, proof.code, proof.issueMethod);
        return { channel: 'email', methodId: factor.id };
      }
      case 'phone': {
        const factor = await this.phoneFactorService.verifyPhoneChallenge(proof.channelChallengeId, proof.code);
        return { channel: 'phone', methodId: factor.id };
      }
      case 'recoveryCode': {
        const factor = await this.recoveryFactorService.verifyRecoveryCode(actorId, proof.code);
        return { channel: 'recoveryCode', methodId: factor.id };
      }
    }
  }

  /**
   * Complete a recovery flow by performing an action authorised by the
   * recovery session.
   *
   * A session performs **one** action, whatever its reason: the several
   * `grantedActions` of a `full_recovery` session are alternatives. It is redeemed
   * before the action runs, so of two concurrent calls only one acts. When the
   * action fails (a refused password, a hook that throws), the session is put back
   * for the time it had left and the caller may try again.
   *
   * A successful `resetPassword`, `rebindMfaFactor`, or `fullRecovery` revokes the
   * actor's existing authentication sessions when an {@link AuthenticationSessionService} was
   * supplied to the constructor; without one, the caller must do it.
   *
   * @throws HTTP 404 when the recovery session has expired, does not exist, or was already used.
   * @throws HTTP 403 when the requested action is not in the session's `grantedActions`.
   * @throws HTTP 501 for `rebindMfaFactor` when no `onRebindMfaFactor` hook is bound. The session is not spent.
   */
  async completeRecovery<K extends string = string>(recoverySessionToken: string, action: RecoveryAction): Promise<CompleteRecoveryResult<K>> {
    const session = await this.sessionService.peek(recoverySessionToken);
    if (!session) {
      throw httpError(404).withDetails({ recoverySessionToken: 'not found' });
    }
    if (!session.grantedActions.includes(action.kind)) {
      throw httpError(403).withDetails({ action: `action ${action.kind} not granted for this recovery session` });
    }

    const { actorId } = session.actor;
    const { hooks } = this.hooksProvider;

    // Only the application can bind a factor, so without the hook nothing would change
    // and reporting success would hide that.
    if (action.kind === 'rebindMfaFactor' && !hooks.onRebindMfaFactor) {
      throw httpError(501)
        .withDetails({ action: 'rebindMfaFactor is not supported' })
        .withInternalDetails({ message: 'no onRebindMfaFactor hook is bound on RecoveryOrchestratorHooksProvider' });
    }

    // The redeem is the arbiter: of two concurrent calls, only one performs an action.
    if (!(await this.sessionService.redeem(recoverySessionToken))) {
      throw httpError(404).withDetails({ recoverySessionToken: 'not found' });
    }
    try {
      await this.performAction(actorId, action);
    } catch (error) {
      // A failed restore costs the caller a retry. The reason the action failed is the error worth reporting.
      await this.sessionService.restore(session).catch(() => undefined);
      throw error;
    }

    // The terminal event: an out-of-band credential change actually happened.
    await this.audit.record({
      type: 'recovery.completed',
      category: 'credential',
      outcome: 'success',
      actorId,
      data: { action: action.kind },
    });

    return {
      actor: session.actor as TargetActor<K>,
      action,
      performedAt: DateTime.utc(),
    };
  }

  /** Dispatch one recovery action to the factor service or hook that performs it. */
  private async performAction(actorId: string, action: RecoveryAction): Promise<void> {
    const { hooks } = this.hooksProvider;

    switch (action.kind) {
      case 'resetPassword': {
        // `revokeExistingSessions` below does the revoking, so it is counted and given the `recovery`
        // reason. With no session service here, leave it to the password service, which may have one.
        await this.passwordFactorService.changePassword(actorId, action.newPassword, {
          revokeSessions: this.authenticationSessionService === undefined,
        });
        await this.passwordFactorService.clearRateLimit(actorId);
        await this.revokeExistingSessions(actorId, 'resetPassword');
        break;
      }
      case 'unlockAccount': {
        await this.passwordFactorService.clearRateLimit(actorId);
        await hooks.onUnlock?.(actorId);
        break;
      }
      case 'rebindMfaFactor': {
        // Factor mutation is application-specific — fan out to the consuming
        // app's hook. The orchestrator's job ends at authorising the rebind.
        await hooks.onRebindMfaFactor?.({ actorId, method: action.method, methodId: action.methodId });
        await this.revokeExistingSessions(actorId, 'rebindMfaFactor');
        break;
      }
      case 'fullRecovery': {
        await hooks.onFullRecovery?.({ actorId, identityProof: action.identityProof });
        await this.revokeExistingSessions(actorId, 'fullRecovery');
        break;
      }
    }
  }

  /**
   * Revoke the actor's existing authentication sessions so tokens minted before
   * the recovery stop working. No-ops when no {@link AuthenticationSessionService}
   * was supplied, in which case the caller has to do this itself.
   */
  private async revokeExistingSessions(actorId: string, action: RecoveryActionKind) {
    if (!this.authenticationSessionService) {
      // The optional dependency was never bound, so every pre-recovery token
      // still works. This event is the only way that misconfiguration is visible.
      await this.audit.record({
        type: 'recovery.sessions_not_revoked',
        category: 'privilege',
        outcome: 'success',
        actorId,
        data: { action },
      });
      return;
    }

    const count = await this.authenticationSessionService.revokeAllForSubject(actorId, 'recovery');
    await this.audit.record({
      type: 'recovery.sessions_revoked',
      category: 'privilege',
      outcome: 'success',
      actorId,
      data: { action, count },
    });
  }
}
