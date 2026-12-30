---
'@maroonedsoftware/servercore': minor
'@maroonedsoftware/koa': minor
'@maroonedsoftware/fastify': minor
'@maroonedsoftware/utilities': patch
'@maroonedsoftware/zod': patch
---

Security: JSON request bodies are no longer rewritten while they are parsed, and converting a bigint string is bounded.

**Breaking:** `defaultParserMappings` no longer sets `bigIntReviver` on its JSON parsers. A string such as `"100n"` in a request body now arrives as that string, not as a `bigint`. Validate the field with `zBigint()` from `@maroonedsoftware/zod`, which could not work before because the value reached it already converted. A route that validates with `z.bigint()` or uses the converted value directly must change. To keep the old behaviour, pass a parser mapping whose `JsonParserOptions` has `reviver: bigIntReviver`.

`bigIntReviver` leaves a string of more than 1000 digits as a string, and `zBigint()` rejects one.
