---
'@maroonedsoftware/servercore': minor
---

Fix server feed replay and SSE framing.

- `handleServerFeed` sends the backlog as fast as the client reads it. A backlog over `maxBufferedBytes` (1 MB) used to drop the client before it received anything, again on every reconnect.
- An event that cannot be JSON-encoded, such as a log line with a circular param, no longer stops the replay and leaves the client connected but never subscribed. The field is sent as `{ "unserializable": true }`.
- `frameEvent` splits `data` at a bare carriage return and removes line breaks from `id` and `event`, and `frameComment` comments every line, so text a user wrote cannot forge another field.
- `maxBufferedBytes` counts what the client has not read before the write, not the frame being written, so one large event no longer drops a client that is keeping up.
- `SseStream.write` and `event` return `false` when the socket is full.
