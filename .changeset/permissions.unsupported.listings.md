---
'@maroonedsoftware/permissions': minor
---

`ModelValidatingTupleRepository` no longer hides that the repository it wraps lacks `listObjects` or `listSubjects`. It answered with an empty list, so `lookupObjects` reported that a subject had access to nothing instead of throwing.

The two methods are now `undefined` on the wrapper when the wrapped repository does not have them. Code that holds a wrapper typed without its repository, as plain `ModelValidatingTupleRepository`, has to check for them before calling, as the base class already required.
