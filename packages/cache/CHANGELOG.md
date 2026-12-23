# @maroonedsoftware/cache

## 0.7.0

### Minor Changes

- 4cf3e77: `CacheIdempotencyStore` no longer runs work again after it has succeeded.

  - A cache error after `work` succeeded used to release the claim, so the redelivery repeated the work (a second payment, say). The completed marker is now retried, and if it still cannot be written the outcome is `processed` with the new `recordError`. Ack it and log it.
  - A run that outlived its in-flight claim and then failed used to erase the completed marker of a later delivery. It now leaves anything it does not own alone.
  - A cache error while counting a failure used to hide the error from `work` and leave the claim in place, so the next redelivery was skipped as a `duplicate`. The error from `work` is now thrown and the claim released.

### Patch Changes

- 3e60eb7: Security: `IoRedisCacheProvider.update` with a `ttl` no longer recreates an entry that was deleted or expired. It already behaved this way without a `ttl`. A session revoked while it was being updated could come back.

## 0.6.1

### Patch Changes

- 81615ac: Correct the published AGENTS.md guides against the source: fix snippets that did not compile, remove exports that do not exist, add missing ones, and bring the dependency lines in line with each package.json. No runtime change.

## 0.6.0

### Minor Changes

- 4500bab: Add atomic set operations to `CacheProvider`: `setAdd(key, member, { ttl? })`, `setRemove(key, member)` and `setMembers(key)`. They let several writers maintain one collection (an index of ids, say) without the lost updates a read-modify-write of a JSON array suffers. `setAdd` only ever extends the set's expiry. `IoRedisCacheProvider` implements them with `SADD` (plus the expiry, in one Lua script), `SREM` and `SMEMBERS`.

  Custom `CacheProvider` subclasses must implement the three new abstract methods.

- 691b176: Add `CacheProvider.take(key)`, an atomic get-and-delete for consuming single-use entries. `IoRedisCacheProvider` implements it with `GETDEL`, which needs Redis 6.2 or later.

  **Breaking for custom providers:** `take` is abstract, so any class that extends or implements `CacheProvider` outside this package must add it. It is deliberately not given a default `get`-then-`delete` implementation, because that would silently lose the atomicity callers rely on. The package is pre-1.0, so this ships as a minor bump.

## 0.5.0

### Minor Changes

- 7587006: Widen optional SDK peer ranges to allow the new majors now tested against: ioredis `^5.10.1 || ^6.0.0` (cache), @google-cloud/storage `^7.14.0 || ^8.0.0` (storage), and @google-cloud/secret-manager `^6.1.1 || ^7.0.0` (appconfig).

### Patch Changes

- 7587006: Update runtime dependency ranges across the workspace (injectkit ^1.7.1, zod ^4.5.4, deepmerge-ts ^8, raw-body ^4, qs ^6.16, kysely ^0.29.5, pg ^8.23, @modelcontextprotocol/sdk ^1.30, @fastify/busboy ^3.2.2, and related minors).

## 0.4.5

### Patch Changes

- be035ce: Ship the MIT LICENSE file in the published package tarball, and link to it from the README.

## 0.4.4

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

## 0.4.3

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

## 0.4.2

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

## 0.4.1

### Patch Changes

- 2a2bcf4: Drop three unused dependencies and correct a stale JSDoc import path.

  `@maroonedsoftware/errors`, `@maroonedsoftware/utilities`, and `rate-limiter-flexible` were declared
  in `dependencies` but never imported by any file under `src/`. Removing them makes `cache` free of
  internal dependencies and trims three packages from every install that pulls it in — `authentication`,
  `discord`, `mcp`, `slack`, `telegram`, and `whatsapp` all depend on it.

  Rate limiting lives in `@maroonedsoftware/koa` (`rateLimiterMiddleware` and the `RateLimiter` DI
  token), not here; the dangling `rate-limiter-flexible` entry made the manifest suggest otherwise.

  The `IoRedisCacheProvider` JSDoc example also showed `import { IoRedisCacheProvider } from '@maroonedsoftware/cache'`,
  which does not resolve — the root barrel deliberately omits it so the core entry never loads the
  optional `ioredis` peer. It now shows the `@maroonedsoftware/cache/ioredis` subpath.

  No runtime behaviour changed.

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

## 0.4.0

### Minor Changes

- de7fef3: Add opt-in webhook de-duplication for at-least-once delivery.

  - **cache**: new `IdempotencyStore` abstraction and default `CacheIdempotencyStore` (backed by the atomic `CacheProvider.add` claim primitive). `deduplicate(key, work, options?)` runs `work` at most once per key across processes, returning `processed` / `duplicate` / `dropped`. It uses an in-flight claim (`inFlightTtl`), a configurable retention window (`retentionTtl`), and a poison-event attempt cap (`maxAttempts`) so a permanently-failing event is dead-lettered rather than reprocessed forever.
  - **slack / discord / telegram / whatsapp**: each dispatch method now accepts an optional trailing `{ idempotency }` argument and exports a per-platform key helper — `slackEventIdempotencyKey`, `discordInteractionIdempotencyKey`, `telegramUpdateIdempotencyKey`, and `whatsappMessageIdempotencyKey` / `whatsappStatusIdempotencyKey`. De-duplication is fully opt-in: when no store is passed, behavior is byte-for-byte unchanged. `@maroonedsoftware/cache` is declared as an optional peer dependency (type-only import, no runtime dependency when unused). See each package README for the recommended durable enqueue-and-ack pattern and the edge de-dup one-liner.

## 0.3.0

### Minor Changes

- dfe5304: Security and robustness hardening across the workspace.

  - **appconfig**: reject `__proto__`/`constructor`/`prototype` key segments in `nestKeys` (prototype-pollution guard), isolate config-change listener errors so one throwing listener can't abort a reload, replace arrays on deep-merge (last-wins) instead of concatenating, and make secret/env resolver prefixes non-greedy and always global.
  - **authentication**: atomically claim the refresh-token `jti` (via the new `CacheProvider.add`) to close a refresh-reuse race, pin JWT verification to `RS256`, bound failed OTP/code attempts on the authenticator/email/phone factors (new `maxValidationAttempts`/`maxVerificationAttempts` options, HTTP 429 when exceeded), and split Basic credentials on the first colon only.
  - **cache**: add `CacheProvider.add` (atomic set-if-absent claim primitive) and make `update` apply `XX` so an expired key is not resurrected without a TTL.
  - **discord/slack/telegram/whatsapp**: add a per-request `requestTimeoutMs` (default 10s), redact secret tokens from REST-client logs, and neutralize `@everyone`/`@here`/broadcast mentions in outgoing text. Discord additionally acks multi-reply interactions out of band.
  - **koa**: reject `origin: '*'` combined with `credentials: true`, honor an inbound `X-Request-Id`, bound the binary parser body (new `BinaryParserOptions`, 20MB default, HTTP 413), and resolve wildcard media-type registrations (e.g. `application/*+json`).
  - **multipart**: bound field/parts counts by default (`MAX_FIELDS`/`MAX_PARTS`) so a field flood cannot exhaust memory.
  - **errors**: map Postgres foreign-key violations (23503) to HTTP 409 Conflict instead of 404.
  - **scim**: enforce `userName` required and unique on user PATCH (400/409).
  - **permissions-dsl**: reject reserved namespace names (JS keywords, permission builders, the `model` export) that would otherwise generate uncompilable output.
  - **utilities**: accept UUID versions 6/7/8 in `isUuid`.
  - **storage**: write files atomically (temp file + rename) so a mid-write crash can't leave a truncated file readable as complete.
  - **jobbroker**: reject the pg-boss work handler when a job in the batch fails so retry/dead-letter policies actually apply.
  - **johnny5**: strip dotenv inline comments on unquoted values without corrupting quoted ones.
  - **zod**: fall back to a stable message for issue codes that carry none.

### Patch Changes

- Updated dependencies [dfe5304]
  - @maroonedsoftware/errors@1.8.0
  - @maroonedsoftware/utilities@1.11.0

## 0.2.2

### Patch Changes

- Updated dependencies [b00d9b4]
  - @maroonedsoftware/errors@1.7.1

## 0.2.1

### Patch Changes

- b759188: Bump shared runtime dependencies: `injectkit` to `^1.6.0` across packages, plus package-specific bumps to `zxcvbn-ts` (authentication), `@slack/web-api` (slack), `mime-types` (storage), and `prettier` (permissions-dsl).

## 0.2.0

### Minor Changes

- 5aa38f5: Move `IoRedisCacheProvider` behind a subpath export so importing the core no longer statically loads `ioredis`. Previously importing anything from `@maroonedsoftware/cache` eagerly required `ioredis`, even for consumers using the `CacheProvider` abstraction with a custom backend; `ioredis` is now an optional peer dependency.

  Breaking: import the ioredis backend from `@maroonedsoftware/cache/ioredis` instead of the package root. The core entry (`CacheProvider`) is unchanged.

## 0.1.9

### Patch Changes

- Updated dependencies [d5ccf3c]
  - @maroonedsoftware/utilities@1.10.0

## 0.1.8

### Patch Changes

- Updated dependencies [7503069]
  - @maroonedsoftware/utilities@1.9.0

## 0.1.7

### Patch Changes

- Updated dependencies [d494e15]
  - @maroonedsoftware/utilities@1.8.0

## 0.1.6

### Patch Changes

- a167ee3: Bump runtime dependencies (notably `injectkit` to 1.4.1) and relax the pgboss job registration type guard so it accepts the updated `Identifier` shape.
- Updated dependencies [a167ee3]
  - @maroonedsoftware/logger@1.1.1

## 0.1.5

### Patch Changes

- Updated dependencies [108c1d4]
  - @maroonedsoftware/errors@1.7.0

## 0.1.4

### Patch Changes

- 4814eff: Round TTL seconds to the nearest integer in `IoRedisCacheProvider`. Redis `EX` only accepts integer seconds, so fractional `Duration` values (e.g. `1500ms`) previously caused ioredis to reject the command.

## 0.1.3

### Patch Changes

- 9e2c2de: chore: update package versions for dependencies and devDependencies
  - @maroonedsoftware/errors@1.6.0
  - @maroonedsoftware/logger@1.1.0
  - @maroonedsoftware/utilities@1.7.0

## 0.1.2

### Patch Changes

- Updated dependencies [7624166]
  - @maroonedsoftware/errors@1.6.0

## 0.1.1

### Patch Changes

- Updated dependencies [4e9ccf4]
  - @maroonedsoftware/utilities@1.7.0
  - @maroonedsoftware/errors@1.5.0

## 0.1.0

### Minor Changes

- 687c984: Implement cache provider for authentication services
  - Introduced a new `@maroonedsoftware/cache` package with a `CacheProvider` interface and an `IoRedisCacheProvider` implementation using ioredis.
  - Updated authentication services to utilize the new cache provider, replacing direct cache provider imports with the new package.
  - Removed the old cache provider implementation from the authentication package.
  - Added tests for the new cache provider to ensure functionality and reliability.
  - Updated README and documentation for the cache package to guide usage and implementation.

### Patch Changes

- Updated dependencies [687c984]
  - @maroonedsoftware/utilities@1.6.0
