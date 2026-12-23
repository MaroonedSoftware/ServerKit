---
'@maroonedsoftware/johnny5': minor
---

**Behaviour change:** `shell.runStreaming` no longer returns `0` for a command that is missing or was killed. It returns `127` when the command is not found, `126` when it cannot be executed, and `128` plus the signal number when a signal ended it, and logs why. A command that timed out and then exited `0` returns `1`.

`envVar` on a command option:

- It now satisfies `required` and wins over `default`. A required option was rejected before the variable was read, and an option with a default never read it.
- For a flag that takes no value, `false`, `0`, `no` and `off` now mean off. They reached `run` as truthy strings.
- An empty variable counts as not set.
- It now works for `--no-…` flags.

`shell.runDetached` with a missing command throws, without also raising an uncaught exception, and no longer leaks the log file descriptor.
