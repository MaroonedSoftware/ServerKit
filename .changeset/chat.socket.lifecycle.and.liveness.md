---
'@maroonedsoftware/discord': minor
'@maroonedsoftware/slack': minor
---

Make the Discord `GatewayClient` and Slack `SocketModeClient` keep exactly one live connection.

- Calling `stop()` then `start()` while a connection was still opening left two sockets open, and a late failure of the first could switch the second run's reconnects off. An abandoned attempt now closes its own socket and changes nothing else.
- A connection that never opened, or opened and never said hello, left the client waiting forever. Both now time out after `connectTimeoutMs` (30 seconds by default) and retry. `start()` rejects if the first connection does not open in that time.
- Slack: `SocketLike` accepts an optional `onPing`. Implement it if your transport exposes ping frames, so a connection that dies without a close is replaced after `pingTimeoutMs` (30 seconds by default). Without it, such a connection is only replaced after the lifetime Slack announced.
- Slack: two `disconnect` notices in a row no longer open two connections.
- Discord: after five failed resumes in a row the client identifies afresh, instead of retrying a resume address that may be gone. `stop()` also forgets the session it ended.
- A socket whose `send` throws is reconnected instead of crashing the process, and a frame that is not a JSON object is ignored.
