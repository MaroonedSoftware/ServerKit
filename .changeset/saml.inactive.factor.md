---
'@maroonedsoftware/saml': patch
---

Security: a deactivated SAML factor no longer signs in, links, or steps up. It answers 401 and records `saml.authorization.failed` with `no_active_factor`.
