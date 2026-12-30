---
'@maroonedsoftware/authentication': minor
---

Stop account recovery from revealing whether an account exists. When `initiateRecovery` is given an `identifier`, every step of the flow now answers a known and an unknown one alike.

- `initiateRecovery` returns one channel that mirrors the identifier, plus `recoveryCode` for `mfa_recovery` and `full_recovery`, less what the policy refuses. It used to list every email and phone factor of a known account, and nothing for an unknown one. `methodId` is a random stand-in for the factor id.
- `issueChannelChallenge` answers an identifier with no account as if it had one, with `alreadyIssued: true` and the new `decoy: true`. Deliver nothing for it, and do not forward either field to the client. `challengeId` is a stand-in too, and `expiresAt` is that of the recovery challenge.
- `verifyChannel` refuses every bad proof with a 400 `{ code: 'not accepted' }`, where it used to pass on the factor service's 400, 401, 404, or 429.
- When the policy refuses a known account, the refusal is recorded in the audit trail but the caller gets a decoy. It gets a 403 only when the policy also denies the reason without an `actor`.
- `identifier` and `actorId` can be passed together, which is how to recover by phone number.

A flow started from an `actorId` alone is unchanged, and still lists every channel on file.
