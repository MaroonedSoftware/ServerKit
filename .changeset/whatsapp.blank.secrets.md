---
'@maroonedsoftware/whatsapp': minor
---

Security: webhook verification refuses a blank `appSecret` (`missing_app_secret`) or `verifyToken` (`missing_configured_verify_token`). An unset environment variable resolves to an empty string, and forged webhooks signed with an empty key were accepted.

`WhatsAppDispatcher` logs a warning when an item was handled but the idempotency store could not record it.
