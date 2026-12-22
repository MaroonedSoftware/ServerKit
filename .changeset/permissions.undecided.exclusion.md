---
'@maroonedsoftware/permissions': minor
---

Security: `check`, `checkDetailed`, `explain`, and `lookupObjects` no longer allow a banned subject through an exclusion.

- With groups that contain each other, a provisional answer from the cycle guard was cached and reused, so `viewer - banned` could allow a banned subject and `viewer & banned` could deny one who had both.
- An exclusion whose subtracted side goes deeper than `maxDepth` now denies, as documented. It used to allow. Raise `maxDepth` if a legitimate check starts to report `maxDepthExceeded`.
- An exclusion whose subtracted side depends on its own answer denies.
- A `tupleToUserset` walk skips parents whose namespace does not define the computed relation instead of throwing `unknown_relation`.
- `ExclusionTrace` gains an optional `inconclusive` flag.
