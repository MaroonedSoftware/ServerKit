---
'@maroonedsoftware/servercore': patch
---

Security: a refused request signature no longer logs the signature that would have been accepted. `DefaultSignaturePolicy` drops `computedSignature` from the denial's `internalDetails`; the signature the request sent is still there.
