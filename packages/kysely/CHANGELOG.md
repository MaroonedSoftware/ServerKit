# @maroonedsoftware/kysely

## 0.10.2

### Patch Changes

- Updated dependencies [9993bdf]
- Updated dependencies [f18f2a0]
  - @maroonedsoftware/utilities@1.11.7

## 0.10.1

### Patch Changes

- 81615ac: Correct the published AGENTS.md guides against the source: fix snippets that did not compile, remove exports that do not exist, add missing ones, and bring the dependency lines in line with each package.json. No runtime change.
- Updated dependencies [81615ac]
  - @maroonedsoftware/errors@1.9.2
  - @maroonedsoftware/utilities@1.11.6

## 0.10.0

### Minor Changes

- 490edbc: Add `TestDatabaseCluster` at `@maroonedsoftware/kysely/testing`: each test file gets its own database, cloned from a template built once per run, and runs that share a cluster sweep each other's abandoned databases without touching a live one. The package now has an `exports` map, so imports of paths other than the package root and `./testing` no longer resolve.

## 0.9.0

### Minor Changes

- b985492: Add `StripSysPeriodPlugin`, an opt-in plugin that keeps a system-versioned table's `sys_period` out of query results. A query that touches a history table keeps the column, wherever that table appears, and so does a raw query. `columns` and `historySuffix` change what it removes and which tables count as history.

## 0.8.0

### Minor Changes

- b14a2d7: Add `DateTimeParameterPlugin` to `KyselyDefaultPlugins`, so Luxon `DateTime` query parameters reach Postgres as ISO strings instead of through `pg`'s `JSON.stringify` fallback. An invalid `DateTime` now throws when the query is compiled rather than reaching the database.

## 0.7.11

### Patch Changes

- Updated dependencies [97a75be]
  - @maroonedsoftware/errors@1.9.1

## 0.7.10

### Patch Changes

- 7587006: Update runtime dependency ranges across the workspace (injectkit ^1.7.1, zod ^4.5.4, deepmerge-ts ^8, raw-body ^4, qs ^6.16, kysely ^0.29.5, pg ^8.23, @modelcontextprotocol/sdk ^1.30, @fastify/busboy ^3.2.2, and related minors).

## 0.7.9

### Patch Changes

- Updated dependencies [e2e968d]
  - @maroonedsoftware/errors@1.9.0

## 0.7.8

### Patch Changes

- be035ce: Ship the MIT LICENSE file in the published package tarball, and link to it from the README.
- Updated dependencies [be035ce]
  - @maroonedsoftware/errors@1.8.5
  - @maroonedsoftware/utilities@1.11.5

## 0.7.7

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.4
  - @maroonedsoftware/utilities@1.11.4

## 0.7.6

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.3
  - @maroonedsoftware/utilities@1.11.3

## 0.7.5

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.2
  - @maroonedsoftware/utilities@1.11.2

## 0.7.4

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/errors@1.8.1
  - @maroonedsoftware/utilities@1.11.1

## 0.7.3

### Patch Changes

- dfe5304: Declare `engines.node >= 22` in the package manifest to match the supported runtime.
- Updated dependencies [dfe5304]
  - @maroonedsoftware/errors@1.8.0
  - @maroonedsoftware/utilities@1.11.0

## 0.7.2

### Patch Changes

- Updated dependencies [b00d9b4]
  - @maroonedsoftware/errors@1.7.1

## 0.7.1

### Patch Changes

- b759188: Bump shared runtime dependencies: `injectkit` to `^1.6.0` across packages, plus package-specific bumps to `zxcvbn-ts` (authentication), `@slack/web-api` (slack), `mime-types` (storage), and `prettier` (permissions-dsl).

## 0.7.0

### Minor Changes

- 2127334: Add `EmptyUpdateRewriteDialect`, a PostgreSQL dialect that turns an empty `UPDATE` (no columns to set — e.g. `.set({})` or a PATCH body whose fields all arrived `undefined`, which Kysely drops) into a no-op `SELECT` of the current row instead of letting PostgreSQL fail with a `42601` syntax error. The statement stays an `UpdateQueryNode` (so `.execute()` still resolves an update result with `numUpdatedRows` of `0n`) but compiles to `SELECT`, so no row is written and no `UPDATE` trigger fires. Also exports the underlying `EmptyUpdateRewriteCompiler` for advanced composition.

## 0.6.5

### Patch Changes

- Updated dependencies [d5ccf3c]
  - @maroonedsoftware/utilities@1.10.0

## 0.6.4

### Patch Changes

- Updated dependencies [7503069]
  - @maroonedsoftware/utilities@1.9.0

## 0.6.3

### Patch Changes

- Updated dependencies [d494e15]
  - @maroonedsoftware/utilities@1.8.0

## 0.6.2

### Patch Changes

- a167ee3: Bump runtime dependencies (notably `injectkit` to 1.4.1) and relax the pgboss job registration type guard so it accepts the updated `Identifier` shape.

## 0.6.1

### Patch Changes

- Updated dependencies [108c1d4]
  - @maroonedsoftware/errors@1.7.0

## 0.6.0

### Minor Changes

- 507cef2: `KyselyPgTypeOverrides` now parses PostgreSQL `DATE` and `TIME` columns as Luxon `DateTime` (UTC), consistent with the existing `TIMESTAMP` and `TIMESTAMPTZ` parsers.

## 0.5.2

### Patch Changes

- db220a1: chore: bump kysely, zod patch versions
  - @maroonedsoftware/errors@1.6.0
  - @maroonedsoftware/utilities@1.7.0

## 0.5.1

### Patch Changes

- Updated dependencies [7624166]
  - @maroonedsoftware/errors@1.6.0

## 0.5.0

### Minor Changes

- 18d3d8b: Enhance Kysely type overrides with TSTZRANGE support
  - Added support for PostgreSQL `TSTZRANGE` type in Kysely type overrides, mapping it to Luxon `Interval`.
  - Updated documentation to reflect the new type mappings and custom parsers.
  - Enhanced tests to cover parsing functionality for `TSTZRANGE`, ensuring correct handling of various timestamp formats.

## 0.4.0

### Minor Changes

- 4e9ccf4: Update error handling and type overrides
  - Updated Kysely type overrides to include custom parsers for `INTERVAL` and `TINTERVAL`, improving PostgreSQL type handling.
  - Renamed `withErrors(errors)` to `withDetails(details)` in the errors package documentation for clarity.
  - Added a class decorator `OnPostgresError` to automatically map PostgreSQL errors to HTTP errors, enhancing error handling in services.
  - Enhanced tests for Kysely type overrides to cover new interval parsing functionality.
  - Added documentation for E.164 international phone number format in the utilities package.

### Patch Changes

- Updated dependencies [4e9ccf4]
  - @maroonedsoftware/utilities@1.7.0
  - @maroonedsoftware/errors@1.5.0

## 0.3.2

### Patch Changes

- Updated dependencies [687c984]
  - @maroonedsoftware/utilities@1.6.0

## 0.3.1

### Patch Changes

- Updated dependencies [5c4756a]
  - @maroonedsoftware/utilities@1.5.0

## 0.3.0

### Minor Changes

- 1b9a5fe: Remove the InferDatabase helper and simplify KyselyRepository to use a DB type parameter. Update the constructor to accept Kysely<DB> and adjust Transaction types in withTransaction/withSerializedTransaction accordingly. Update README example to reflect the new generic and remove the redundant constructor, and update tests to use KyselyRepository<TestDB> and simplify mockImplementation callbacks to single-line lambdas. This is a type-level refactor to make the repository API simpler while preserving runtime behavior.

## 0.2.0

### Minor Changes

- e734dbd: Introduce an InferDatabase<T> helper and make KyselyRepository generic over the concrete Kysely instance (TKysely extends Kysely<any>) instead of the DB type directly. Update constructor and transaction method signatures to use Transaction<InferDatabase<TKysely>>. This lets the repository infer the DB schema from the provided Kysely instance and avoids repeating the DB type parameter.

## 0.1.0

### Minor Changes

- dac59da: adding kysely package
