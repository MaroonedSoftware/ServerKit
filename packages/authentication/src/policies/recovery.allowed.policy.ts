import { Injectable } from 'injectkit';
import { Policy, PolicyEnvelope, PolicyResult } from '@maroonedsoftware/policies';
import { TargetActor } from '../mfa/types.js';
import { RecoveryChannel, RecoveryEligibleChannel, RecoveryReason } from '../recovery/types.js';

/**
 * Context for {@link RecoveryAllowedPolicy}. Supplied by
 * {@link RecoveryOrchestrator} at each state transition so the policy can gate
 * recovery globally (e.g. an org-wide kill switch) or differentially by
 * scenario, channel, or actor flags.
 */
export interface RecoveryAllowedPolicyContext<K extends string = string> {
  /**
   * Resolved actor when known; `undefined` for an unrecognised identifier. When recovery starts from an identifier the policy is asked
   * without an actor as well: only that answer reaches the caller, so deny here to switch a reason off for everyone.
   */
  actor?: TargetActor<K>;
  /** Why the actor is recovering. */
  reason: RecoveryReason;
  /** Channels the orchestrator has computed from the actor's factors. */
  eligibleChannels?: RecoveryEligibleChannel[];
  /** The one channel being used. Set when a channel is issued or verified, and when the channels to offer are filtered; absent on the initial check. */
  channel?: RecoveryChannel;
  /** Optional flag set by upstream (e.g. an admin tool) when the actor has been approved to recover without a recovery code. */
  recoveryAdminApproved?: boolean;
}

/**
 * Default rule for deciding whether recovery is allowed.
 *
 * - Without an actor, allows, so the orchestrator can answer an unknown identifier
 *   as it does a known one. The rule on `channel` below applies all the same, so
 *   that both are offered the same channels.
 * - For known actors:
 *   - `password_reset` and `unlock` allow when at least one eligible channel
 *     exists.
 *   - `mfa_recovery` and `full_recovery` require `recoveryAdminApproved === true`,
 *     or that the actor has recovery codes **and proves the recovery with one**:
 *     any other `channel` is denied. Full recovery replaces every other factor.
 *     MFA recovery replaces the second one, so if an inbox or a phone number were
 *     enough for it, a `password_reset` over the same channel would complete the
 *     takeover.
 *
 * Subclass to layer organisation-wide overrides (recovery disabled, IP allow
 * lists, deny lists, additional admin gating), or to set
 * `recoveryAdminApproved` for an actor your support tooling has approved, then
 * re-register under the `'auth.recovery.allowed'` name in your DI container.
 */
@Injectable()
export class RecoveryAllowedPolicy extends Policy<RecoveryAllowedPolicyContext> {
  async evaluate(context: RecoveryAllowedPolicyContext, _envelope: PolicyEnvelope): Promise<PolicyResult> {
    const channels = context.eligibleChannels ?? [];
    const needsRecoveryCode = (context.reason === 'mfa_recovery' || context.reason === 'full_recovery') && !context.recoveryAdminApproved;

    // Before the actor is looked at: a difference in the channels offered would reveal whether there is one.
    if (needsRecoveryCode && context.channel !== undefined && context.channel !== 'recoveryCode') {
      return this.deny(`${context.reason}_requires_recovery_code`);
    }

    if (!context.actor) {
      return this.allow();
    }

    if (needsRecoveryCode && !channels.some(c => c.channel === 'recoveryCode')) {
      return this.deny(`${context.reason}_not_authorised`);
    }

    // An approved full recovery may rest on the identity proof alone.
    if (context.reason === 'full_recovery') {
      return this.allow();
    }

    if (channels.length === 0) {
      return this.deny('no_eligible_channel');
    }

    return this.allow();
  }
}
