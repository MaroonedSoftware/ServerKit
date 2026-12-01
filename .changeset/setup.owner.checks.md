---
'@maroonedsoftware/authentication': patch
---

A pending authenticator or passkey setup can no longer be used across accounts. `createFidoFactorFromRegistration` now answers 400 with `{ actorId: 'invalid actor' }` when the actor completing a registration is not the one that started it, as `createAuthenticatorFactorFromRegistration` already did; before, one account could complete another account's pending passkey setup. `registerAuthenticatorFactor` and `registerFidoFactor` answer 400 with `{ registrationId: 'invalid registration' }` when the supplied `registrationId` names another actor's pending setup, instead of returning that setup's secret or challenge. Completing a setup now clears the actor's open-setup pointer only while it still names that setup, so a newer setup started in the meantime stays reachable.
