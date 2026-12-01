---
'@maroonedsoftware/authentication': patch
---

Pending authenticator and FIDO registrations are now bounded to one per account. Starting a new registration (for example by passing a new `registrationId` to `registerAuthenticatorFactor` or `registerFidoFactor`) deletes the account's previous pending registration instead of leaving it cached until it expires, so a caller that supplies a fresh id on every call no longer grows the cache. A superseded `registrationId` can no longer be completed and answers 404, like an expired one. Calling again with no id, or with the id of the registration still open, still returns that registration with `alreadyRegistered: true`.

Pending authenticator registrations no longer cache the QR code PNG. `registerAuthenticatorFactor` rebuilds `qrCode` from the cached provisioning URI when it returns an open registration, so the return shape is unchanged. Registrations cached by earlier releases still read and complete.
