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
  /** Resolved actor when known; `undefined` for an unrecognised identifier (the policy may still allow an anonymous challenge to avoid user enumeration). */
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
 * - Always allows the initial `initiateRecovery` lookup to proceed so the
 *   orchestrator can return an empty-channels challenge for unknown identifiers
 *   (defends against user enumeration).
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
    // Unknown actor: allow the orchestrator to surface an empty-channels challenge
    // without revealing whether the identifier exists.
    if (!context.actor) {
      return this.allow();
    }

    const channels = context.eligibleChannels ?? [];

    if ((context.reason === 'mfa_recovery' || context.reason === 'full_recovery') && !context.recoveryAdminApproved) {
      if (!channels.some(c => c.channel === 'recoveryCode')) {
        return this.deny(`${context.reason}_not_authorised`);
      }
      if (context.channel !== undefined && context.channel !== 'recoveryCode') {
        return this.deny(`${context.reason}_requires_recovery_code`);
      }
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
