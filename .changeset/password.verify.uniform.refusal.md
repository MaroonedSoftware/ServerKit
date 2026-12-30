---
'@maroonedsoftware/authentication': minor
---

Security: `PasswordFactorService.verifyPassword` no longer reveals the state of an account to a caller who does not know its password.

- A missing or inactive factor answers 401 `invalid_credentials`, the same as a wrong password. It answered `invalid_factor`.
- `reset_password` is answered only when the password was right. It was answered before the password was checked.
- A missing factor costs one password hash, so the response time no longer gives it away.

A client that branched on `invalid_factor` for passwords has to stop. The `password.verify.failed` audit event still carries the real reason.
