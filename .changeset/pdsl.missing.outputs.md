---
'@maroonedsoftware/permissions-dsl': patch
---

`pdsl compile` writes a generated file again when it was deleted or edited since the last run. It used to report the file as reused from cache and leave it missing. `compile(config, { dryRun: true })` now reports such files too, so the `johnny5` permissions check catches them.
