---
'@maroonedsoftware/fastify': minor
'@maroonedsoftware/johnny5': minor
---

Line up optional peer ranges with the packages they are used alongside:

- `johnny5`: `kysely` moves from `^0.28.0` to `^0.29.5`. The old range could never be met together with `@maroonedsoftware/kysely`. If you use `@maroonedsoftware/johnny5/kysely` on Kysely 0.28, upgrade it.
- `johnny5`: `ioredis` 6 is now accepted, and the range is `^5.10.1 || ^6.0.0`, as in `@maroonedsoftware/cache`.
- `johnny5`: `pg` moves from `^8.20.0` to `^8.21.0`, as in `@maroonedsoftware/appconfig`.
- `fastify`: `zod` moves from `^4.5.4` to `^4.6.6`, which `@maroonedsoftware/zod` already needs. An older `zod` meant two copies in one app.
