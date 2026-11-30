---
'@maroonedsoftware/mcp': minor
---

A tool can now ask the person a question mid call. In a stateful session whose client declared form elicitation, `McpToolContext.elicit(params, { timeoutMs })` sends `elicitation/create` on the tool call's own response stream and resolves with the answer; it is absent in stateless mode and for a client that did not declare it, and `mcpElicitationSupport(context)` says which. The wait does not count against `requestTimeoutMs`.

Stateful sessions are safer to run: a session id the registry does not hold is answered `404 Session not found` (`-32001`) rather than 400, so a client re-initializes after a restart; a session is bound to the authentication subject that opened it and answers 404 to anybody else; and a session idle past the new `sessionIdleTimeoutMs` (default 30 minutes) is closed, never while a request is in flight.
