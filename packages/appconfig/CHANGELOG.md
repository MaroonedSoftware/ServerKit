# @maroonedsoftware/appconfig

## 2.8.0

### Minor Changes

- 4977f9a: **Behaviour change:** `AppConfigSourceDotenv` no longer replaces variables the process already had. `overrideProcessEnv` now defaults to `false`, so a stray `.env` cannot override a container's settings in `process.env`. Pass `overrideProcessEnv: true` for the old behaviour. Values a dotenv source wrote itself are still updated on reload.

  Fixes to hot reload:

  - A reload resolves `${…}` tokens afresh. They were resolved in place on the stored snapshots, so rotated secrets and changed `${ref:…}` targets could be missed until a restart.
  - Reloads run one at a time. When two sources changed together, one update could be lost.

  Other fixes:

  - `${ref:…}` interpolation keeps `$` sequences in the referenced value intact.
  - An empty or comment-only YAML file is an empty layer. It used to wipe the config from earlier sources. A file holding only a single value is now an error.
  - `AppConfigSourcePostgres` releases its connection when `LISTEN` fails.

  New: `new AppConfigResolverEnv(undefined, { missing: 'throw' })` fails when a referenced variable is not set. The default is still an empty string.

## 2.7.1

### Patch Changes

- 81615ac: Correct the published AGENTS.md guides against the source: fix snippets that did not compile, remove exports that do not exist, add missing ones, and bring the dependency lines in line with each package.json. No runtime change.
- Updated dependencies [81615ac]
  - @maroonedsoftware/errors@1.9.2
  - @maroonedsoftware/logger@1.1.10

## 2.7.0

### Minor Changes

- fd37d3b: Add `optionalConfigString`, `requireConfigString`, `configNumber` and `configBoolean`, the readers each app was carrying its own copy of. `AppConfigResolverEnv` no longer treats `$&` or `$$` in a value as a replacement pattern, and keeps a number as text when parsing would change it, so a password of `1.50` stays `1.50` and a long digit string keeps its precision.

## 2.6.1

### Patch Changes

- Updated dependencies [97a75be]
  - @maroonedsoftware/errors@1.9.1

## 2.6.0

### Minor Changes

- 7587006: Widen optional SDK peer ranges to allow the new majors now tested against: ioredis `^5.10.1 || ^6.0.0` (cache), @google-cloud/storage `^7.14.0 || ^8.0.0` (storage), and @google-cloud/secret-manager `^6.1.1 || ^7.0.0` (appconfig).

### Patch Changes

- 7587006: Update runtime dependency ranges across the workspace (injectkit ^1.7.1, zod ^4.5.4, deepmerge-ts ^8, raw-body ^4, qs ^6.16, kysely ^0.29.5, pg ^8.23, @modelcontextprotocol/sdk ^1.30, @fastify/busboy ^3.2.2, and related minors).
- Updated dependencies [7587006]
  - @maroonedsoftware/logger@1.1.9

## 2.5.1

### Patch Changes

- Updated dependencies [e2e968d]
  - @maroonedsoftware/errors@1.9.0

## 2.5.0

### Minor Changes

- 3ce5586: Add `AppConfigSourceEnv`, which reads the process environment as a configuration layer.

  `AppConfigSourceDotenv` reads a `.env` FILE and `AppConfigResolverEnv` only rewrites `${env:…}` tokens inside values somebody already wrote, so an application configured the way a container configures one — variables on the process — had no layer that read them. It fell through to its defaults in code, silently, and only in the deployment where nobody had written a `.env`.

  The environment is captured when the source is constructed, so an application that scrubs its secrets out of `process.env` after boot does not lose them at the next reload. Pass `snapshot: false` for the older behaviour of reading it every time. `groupSeparator` matches the dotenv source's, so `A__B` nests the same way whichever layer it arrives through.

## 2.4.6

### Patch Changes

- be035ce: Ship the MIT LICENSE file in the published package tarball, and link to it from the README.
- Updated dependencies [be035ce]
  - @maroonedsoftware/errors@1.8.5
  - @maroonedsoftware/logger@1.1.8

## 2.4.5

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.4
  - @maroonedsoftware/logger@1.1.7

## 2.4.4

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.3
  - @maroonedsoftware/logger@1.1.6

## 2.4.3

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.2
  - @maroonedsoftware/logger@1.1.5

## 2.4.2

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.1
  - @maroonedsoftware/logger@1.1.4

## 2.4.1

### Patch Changes

- 7501d83: Widen a literal `defaultValue` to its base primitive in `AppConfig.get` for loosely-typed configs.

  `get('JWT_PRIVATE_KEY', '')` on a `Record<string, unknown>` config was typed `''` rather than `string`, so any later assignment of a real value failed. The default value's type parameter is constrained by `NonNullable<T[K]>`, which is `{}` for a loose config, and TypeScript preserves literal types when inferring to a parameter whose constraint admits primitives.

  Widening applies only to the loosely-typed branch. A typed config still returns its declared value type, so `get('mode', 'a')` on `{ mode: 'a' | 'b' }` remains `'a' | 'b'`. Use `getAs<U>(key)` if you want a literal type back from a loose config.

## 2.4.0

### Minor Changes

- 6568f36: Remove the coercing `AppConfig` accessors: `getString`, `getNumber`, `getBoolean`, and `getObject`.

  All four coerced unconditionally, which produced wrong answers for config that arrives as strings: `getBoolean` mapped `'false'` to `true`, `getString` on a missing key returned the literal `'undefined'`, and `getNumber` on a missing key returned `NaN`. `getObject` returned bare `object`, which was unusable without a further cast.

  Use the overloaded `get(key)` / `get(key, defaultValue)` for reads, and `getAs<U>(key)` when you need to cast to a specific type. Callers that relied on the old coercion should convert explicitly at the call site, or validate the raw value.

## 2.3.0

### Minor Changes

- 6327141: feat(dotenv): add options to control process.env population and overriding behavior

  - Introduced `populateProcessEnv` option to determine if parsed environment variables should be added to `process.env`, defaulting to `true`.
  - Added `overrideProcessEnv` option to control whether existing `process.env` variables should be overridden, also defaulting to `true`.
  - Updated tests to verify the behavior of these new options, ensuring correct handling of environment variable mutations.

## 2.2.0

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
- Updated dependencies [dfe5304]
  - @maroonedsoftware/logger@1.1.3
  - @maroonedsoftware/errors@1.8.0

## 2.1.2

### Patch Changes

- Updated dependencies [b00d9b4]
  - @maroonedsoftware/errors@1.7.1

## 2.1.1

### Patch Changes

- b759188: Bump shared runtime dependencies: `injectkit` to `^1.6.0` across packages, plus package-specific bumps to `zxcvbn-ts` (authentication), `@slack/web-api` (slack), `mime-types` (storage), and `prettier` (permissions-dsl).
- Updated dependencies [b759188]
  - @maroonedsoftware/logger@1.1.2

## 2.1.0

### Minor Changes

- af20061: Move the Postgres, YAML, and AWS/GCP secret-manager backends behind subpath exports so importing the core no longer statically loads `pg`, `yaml`, or the cloud SDKs. Previously importing anything from `@maroonedsoftware/appconfig` eagerly required all four, forcing every consumer to install them even to read a JSON or dotenv file; they are now optional peer dependencies.

  Breaking: import these from their subpaths instead of the package root —

  - `@maroonedsoftware/appconfig/postgres` — `AppConfigSourcePostgres`, `AppConfigResolverPostgres`
  - `@maroonedsoftware/appconfig/yaml` — `AppConfigSourceYaml`
  - `@maroonedsoftware/appconfig/aws` — `AppConfigSourceAwsSecrets`, `AppConfigResolverAwsSecrets`
  - `@maroonedsoftware/appconfig/gcp` — `AppConfigSourceGcpSecrets`, `AppConfigResolverGcpSecrets`

  The core entry (file/JSON/dotenv/fetch sources, the env resolver, live-config wiring) is unchanged.

## 2.0.0

### Major Changes

- bae9e10: Restructure configuration around **sources** (load a layer) and **resolvers** (substitute `${scheme:…}` reference tokens). Breaking changes:

  - "Providers" are renamed to "resolvers": `AppConfigProvider*` → `AppConfigResolver*` (`Env` / `AwsSecrets` / `GcpSecrets` / `Postgres`, plus the `AppConfigResolver` interface and `AppConfigKeyedResolver` base).
  - Secret/file/remote loading moves into dedicated sources: `AppConfigSourceFile` (base for `Json` / `Yaml` / `Dotenv`), `AppConfigSourceFetch` (base for `AwsSecrets` / `GcpSecrets`), and `AppConfigSourcePostgres` (file renamed to `app.config.source.postgres.ts`).
  - Live configuration is wired through `AppConfigModule` and `AppConfigSection` over a reloadable `AppConfigStore`, replacing the previous options manager/monitor.
  - `AppConfigBuilder` now exposes `buildSnapshot()` (one-shot, immutable) and `buildStore()` (hot-reloadable) instead of a single `build()`, and the pipeline passes are exported standalone: `buildConfigObject`, `resolveValues`, `resolveReferences`.

## 1.9.0

### Minor Changes

- c8f0fa4: Add `AppConfigPostgresSource`, a configuration source that loads key/value rows from a Postgres table (configurable schema, table, and key/value columns). Connection parameters and schema are supplied via the injectable `AppConfigPostgresSourceOptions`. `pg` is a new optional peer dependency.

## 1.8.1

### Patch Changes

- 75e4ce2: Fix `AppConfig.get(key, defaultValue)` returning `{}` instead of the default value's type on loosely-typed configs (e.g. `Record<string, unknown>`). The default value's type is now preserved, so `config.get('KEY', 'fallback')` is typed as `string`.

## 1.8.0

### Minor Changes

- 54af043: Add `AppConfig.has(key)` to check whether a value is present (not `undefined` or `null`), and a `get(key, defaultValue)` overload that falls back only when the stored value is missing — not when it is merely falsy.

## 1.7.0

### Minor Changes

- 1106274: Add live configuration support: an `AppConfigStore` that rebuilds the config on demand (e.g. when a secret rotates) and swaps it in only on a successful rebuild, plus an `IOptions`-style accessor trio — `AppConfigOptions<T>` (static boot snapshot), `AppConfigOptionsSnapshot<T>` (per-request scoped), and `AppConfigOptionsMonitor<T>` (live singleton with `.current` and `onChange`). `AppConfigOptionsManager` keeps the monitors in sync with the store, and `registerAppConfigOptions` wires the tiers into an InjectKit registry following the existing class-token convention. `onChange` listeners may be async, are skipped for structurally-identical reloads, and have their failures reported via `@maroonedsoftware/logger` (a new workspace dependency) without affecting the swap or other listeners.

## 1.6.0

### Minor Changes

- a0e9bd2: Add `AppConfigProviderAwsSecrets`, a provider that resolves `${aws:SECRET_ID}` references against AWS Secrets Manager. Mirrors the GCP provider: an optional `region` (resolved from the standard AWS provider chain when omitted) and an optional `prefix` regex. Supports both `SecretString` and `SecretBinary` secrets, attempts to JSON-parse resolved values, and throws a `ServerkitError` (rather than silently substituting an empty string) when a secret cannot be resolved. Requires the new `@aws-sdk/client-secrets-manager` peer dependency.

## 1.5.1

### Patch Changes

- a167ee3: Bump runtime dependencies (notably `injectkit` to 1.4.1) and relax the pgboss job registration type guard so it accepts the updated `Identifier` shape.

## 1.5.0

### Minor Changes

- 108c1d4: Cross-package security and correctness audit.
  - **authentication**: `JwtAuthenticationIssuer.parse` now receives both the raw `token` and the decoded `payload` (was just `payload`) — implementations **must** verify the signature against trusted key material because the payload is unverified. `JwtProvider` accepts an optional `pemPublicKey` and now verifies tokens with the public key (derived from the private PEM when not supplied) so verification paths never have to hold the signing key. `updateSession` resets `expiresAt` to `now + expiration` (absolute) instead of stacking it on top of the existing expiry — a chatty client can no longer extend a session past its configured lifetime. FIDO assertion verification rejects factors that are missing their replay counter instead of silently degrading to "no counter check". Magic-link redirect HTML now embeds the URL via `JSON.stringify` so the assignment string cannot be escaped. Authorization-header parsing splits on the first space only, preserving multi-token credentials such as `Digest username="…", nonce="…"`.
  - **encryption**: `EncryptionProvider.createKey` is now `async` and derives keys with **Argon2id** (the OWASP-recommended memory-hard KDF, shared with `Argon2idPasswordHashProvider` via the new `ARGON2ID_DEFAULTS` export) instead of PBKDF2-HMAC-SHA512 at 65 535 iterations. Callers must `await` and any keys previously derived from a passphrase will no longer match — re-derive and re-encrypt. The per-id lock chain inside `InMemoryKmsProvider` was rewritten with `async`/`await`, fixing a `prev.then(fn, fn)` bug that broke serialisation when a queued operation rejected. Removed an unreachable `KeyRetiredError` guard on the encrypt path. `kms/in-memory.kms.provider.ts` renamed to `kms/in.memory.kms.provider.ts` to match the project's dot-separated filename convention — deep imports must update the path.
  - **errors**: The `@OnError` decorator now **rethrows** the original error after invoking the handler. Handlers that map errors continue to work (they throw their replacement, which short-circuits the rethrow); handlers that only logged and swallowed will start propagating errors. `isPostgresError` is stricter — it requires `code` to be a string in the 5-character SQLSTATE shape, so generic Node errors (`ENOENT`, axios errors with a `code`, etc.) are no longer mis-routed through the Postgres mapper.
  - **appconfig**: `AppConfigProviderGcpSecrets.getSecret` now throws a `ServerkitError` (with the original error attached as `cause` and `secretId` / `projectId` in `internalDetails`) when Secret Manager rejects, instead of silently substituting `''` and booting the service with empty passwords / API keys. `canParse` resets the regex's `lastIndex` before testing, fixing a stateful-`/g`-flag bug that returned `false` for matching strings on subsequent calls. `AppConfigBuilder.build()` now returns an empty config when no sources are registered instead of crashing on `deepmerge()` of zero arguments. Added a workspace dependency on `@maroonedsoftware/errors`.
  - **jobbroker**: `PgBossJobRunner` now `await`s `pgboss.work(...)` and wraps the per-batch job execution in `Promise.allSettled`, so pg-boss no longer marks a batch complete before the jobs have actually finished. Each job in a batch now resolves its own `Job` instance from the DI container, matching the documented "resolved for each execution" contract.
  - **koa**: `requireSignature` middleware compares HMAC digests with `crypto.timingSafeEqual` (with a length guard for missing/short signatures) instead of `!==`, removing a timing-attack vector on webhook signatures.
  - **scim**: `ScimUserService` and `ScimGroupService` use Luxon `DateTime.utc().toISO()` for `meta.created` / `meta.lastModified` instead of native `Date#toISOString()`, matching the project-wide Luxon convention.

### Patch Changes

- Updated dependencies [108c1d4]
  - @maroonedsoftware/errors@1.7.0

## 1.4.1

### Patch Changes

- 9e2c2de: chore: update package versions for dependencies and devDependencies

## 1.4.0

### Minor Changes

- 922f585: upgrading to typescript 6

## 1.3.0

### Minor Changes

- 64fdc6c: adding group nesting keys to appconfig dotenv

## 1.2.0

### Minor Changes

- 5ded700: adding getAs function to appconfig

## 1.1.0

### Minor Changes

- dc9e6d1: update packages

## 1.0.0

### Major Changes

- 2d69860: Initial release
