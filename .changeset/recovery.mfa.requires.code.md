---
'@maroonedsoftware/authentication': minor
---

Require a recovery code for `mfa_recovery`, so that one mailbox or phone number can no longer reset the password and then replace the second factor.

- The default `RecoveryAllowedPolicy` denies `email` and `phone` for `mfa_recovery` with `mfa_recovery_requires_recovery_code`, and an actor with no recovery codes with `mfa_recovery_not_authorised`. To allow either for an approved actor, subclass the policy and set `recoveryAdminApproved`.
- `initiateRecovery` offers only the channels the policy accepts, for every reason.
- `completeRecovery` revokes the actor's existing sessions after `rebindMfaFactor`, as it does for `resetPassword` and `fullRecovery`.
- `completeRecovery` answers `rebindMfaFactor` with a 501 when no `onRebindMfaFactor` hook is bound. It used to report success without changing anything.
