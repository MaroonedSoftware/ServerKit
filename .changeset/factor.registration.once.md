---
'@maroonedsoftware/authentication': patch
---

Security: one email, phone, or authenticator registration can no longer create two factors. Completion spends the registration before it creates the factor, as passkey registration already did, so concurrent completions create one factor and the others get a 404.

If your repository's `createFactor` throws, the registration is already spent and the user starts a new one. It used to stay open for a retry.
