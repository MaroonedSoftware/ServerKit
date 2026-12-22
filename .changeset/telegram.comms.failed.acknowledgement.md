---
'@maroonedsoftware/telegram': patch
---

`dispatchTelegram` no longer rejects when `answerCallbackQuery` fails. A slow button handler that succeeded could end in "query is too old", so the webhook returned a 500 and Telegram redelivered the update and ran the handler again. A failed acknowledgement also hid the handler's own error.
