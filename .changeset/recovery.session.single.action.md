---
'@maroonedsoftware/authentication': minor
---

Close races in account recovery.

- `completeRecovery` redeems the recovery session before it acts, so two concurrent calls can no longer both perform an action. When the action fails, the session is put back for the time it had left. A `full_recovery` session was already spent by its first action; it is now documented that its `grantedActions` are alternatives.
- `verifyChannel` answers 404 when a concurrent call has already redeemed the challenge, instead of minting a second recovery session.
- `issueChannelChallenge` no longer extends the life of the recovery challenge, or brings back one redeemed in the meantime.
- `RecoverySessionService` has a new `restore(session)` method.
