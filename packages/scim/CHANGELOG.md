# @maroonedsoftware/scim

## 2.0.0

### Major Changes

- 038353c: Security: SCIM routes can no longer be mounted without authentication by accident.

  **Breaking:** `routeGuards` is required by `createScimRouter` and `scimRoutes`, and has to hold at least one guard. Leaving it out used to mount user and group creation, update, and deletion open to anyone. Both now throw a `ServerkitError` when the routes are built. Pass `routeGuards: 'none'` to mount them open, when something in front of the server authenticates them.

  **Breaking, Fastify only:** `routeGuards` run as `onRequest` hooks instead of `preHandler`, so a refused request's body is never read. A guard of your own that reads `request.body` finds it unset. `requireScimScope` needs no change.

### Patch Changes

- fcc16cf: Fix a denial of service in `applyScimPatch`: a crafted schema URN in a PATCH path, or in a key of a pathless value, could block the event loop for tens of seconds. URNs are now split in linear time, and a path or key longer than 512 characters, filter included, is refused with a 400 `invalidPath`.
- 78fc4f7: Remove optional peers, and one dependency, the package never imported:

  - `mcp`: the optional `@maroonedsoftware/cache` peer. You can still back the SDK's `eventStore` with it; declare it in your app.
  - `scim`: the optional `koa` peer, which `@maroonedsoftware/koa` already requires, and the `@maroonedsoftware/utilities` dependency.

- Updated dependencies [d13f616]
- Updated dependencies [6a66473]
- Updated dependencies [2049a8e]
- Updated dependencies [84d36f2]
- Updated dependencies [9993bdf]
- Updated dependencies [11454ee]
- Updated dependencies [526b6f5]
- Updated dependencies [52dd812]
- Updated dependencies [8cf0179]
- Updated dependencies [ecb1f7f]
- Updated dependencies [5912f80]
- Updated dependencies [a8c7665]
- Updated dependencies [fef6b8c]
- Updated dependencies [9a92084]
- Updated dependencies [bca5c2a]
- Updated dependencies [30f689f]
- Updated dependencies [eb262c6]
- Updated dependencies [78fc4f7]
  - @maroonedsoftware/koa@4.2.0
  - @maroonedsoftware/fastify@0.5.0
  - @maroonedsoftware/authentication@8.0.0

## 1.2.0

### Minor Changes

- 17adccc: Security: a PATCH with a very long dotted path no longer runs the process out of memory. A path of more than 10 segments is a 400 `invalidPath`.

  `applyScimPatch` fixes:

  - `remove` with a `value` removes only the listed elements. Entra ID removes group members this way, and it used to empty the group.
  - Paths qualified by a schema URN (`urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department`) reach the extension attribute instead of creating a stray key. Paths used as the keys of a pathless operation work too.
  - Attribute names of the bundled schemas are case-insensitive, and `"True"` / `"False"` are stored as booleans for boolean attributes, so `Active: "False"` deactivates the user.
  - A value-path `add` that matches nothing creates the element the filter describes, and `remove` of a sub-attribute removes only that sub-attribute.
  - `eq` and `ne` in value paths ignore case unless the attribute is `caseExact`.
  - A malformed operation is a 400 instead of a 500.

### Patch Changes

- Updated dependencies [3e60eb7]
  - @maroonedsoftware/authentication@7.1.0
  - @maroonedsoftware/fastify@0.4.20
  - @maroonedsoftware/koa@4.1.7

## 1.1.12

### Patch Changes

- Updated dependencies [0d8d021]
- Updated dependencies [ce25efb]
- Updated dependencies [1f4c3fc]
- Updated dependencies [a8ded17]
- Updated dependencies [4278907]
  - @maroonedsoftware/authentication@7.0.0
  - @maroonedsoftware/fastify@0.4.19
  - @maroonedsoftware/koa@4.1.6

## 1.1.11

### Patch Changes

- Updated dependencies [77c2098]
  - @maroonedsoftware/authentication@6.11.0
  - @maroonedsoftware/fastify@0.4.18

## 1.1.10

### Patch Changes

- Updated dependencies [8153a7a]
  - @maroonedsoftware/authentication@6.10.1
  - @maroonedsoftware/fastify@0.4.17

## 1.1.9

### Patch Changes

- Updated dependencies [a2da287]
  - @maroonedsoftware/authentication@6.10.0
  - @maroonedsoftware/fastify@0.4.16

## 1.1.8

### Patch Changes

- Updated dependencies [46a118f]
- Updated dependencies [90f4cbd]
  - @maroonedsoftware/authentication@6.9.0
  - @maroonedsoftware/fastify@0.4.15

## 1.1.7

### Patch Changes

- 81615ac: Correct the published AGENTS.md guides against the source: fix snippets that did not compile, remove exports that do not exist, add missing ones, and bring the dependency lines in line with each package.json. No runtime change.
- Updated dependencies [81615ac]
  - @maroonedsoftware/authentication@6.8.1
  - @maroonedsoftware/errors@1.9.2
  - @maroonedsoftware/fastify@0.4.14
  - @maroonedsoftware/koa@4.1.5
  - @maroonedsoftware/logger@1.1.10
  - @maroonedsoftware/utilities@1.11.6

## 1.1.6

### Patch Changes

- @maroonedsoftware/fastify@0.4.13
  - @maroonedsoftware/koa@4.1.4

## 1.1.5

### Patch Changes

- Updated dependencies [0345392]
  - @maroonedsoftware/authentication@6.8.0
  - @maroonedsoftware/fastify@0.4.12

## 1.1.4

### Patch Changes

- Updated dependencies [6993312]
- Updated dependencies [ab5d46d]
- Updated dependencies [6d74f67]
- Updated dependencies [44cbc0e]
- Updated dependencies [a3205b1]
- Updated dependencies [9c62bf3]
- Updated dependencies [df15d43]
  - @maroonedsoftware/authentication@6.7.0
  - @maroonedsoftware/fastify@0.4.11

## 1.1.3

### Patch Changes

- Updated dependencies [bafd84f]
  - @maroonedsoftware/authentication@6.6.0
  - @maroonedsoftware/fastify@0.4.10

## 1.1.2

### Patch Changes

- Updated dependencies [42100e9]
  - @maroonedsoftware/authentication@6.5.0
  - @maroonedsoftware/fastify@0.4.9

## 1.1.1

### Patch Changes

- Updated dependencies [d5d8c23]
  - @maroonedsoftware/authentication@6.4.0
  - @maroonedsoftware/fastify@0.4.8

## 1.1.0

### Minor Changes

- 403645e: `scimRoutes` and `createScimRouter` take `resolveServices` in place of the three service instances, called with each request after the route guards, so repositories can be request-scoped (a per-request transaction or tenant). `fromRequestContainer`, from `/fastify` and `/koa`, resolves `ScimUserService`, `ScimGroupService` and `ScimServiceProviderService` from the request's scoped container. `ScimRoutesOptions` and `CreateScimRouterOptions` are now type aliases, and the root entry exports `ScimServices` and the option types.

  `requireScimScope` and `hasScimScope` read the session's delegated scopes (an `ApiKeyService` key's, or an OAuth grant's) when it carries no `claims.scimScopes`, so a key issued to an identity provider works without minting a custom claim. A session that sets `scimScopes` is read as before.

## 1.0.2

### Patch Changes

- Updated dependencies [653ba6b]
  - @maroonedsoftware/koa@4.1.3
  - @maroonedsoftware/fastify@0.4.7

## 1.0.1

### Patch Changes

- @maroonedsoftware/fastify@0.4.6
  - @maroonedsoftware/koa@4.1.2

## 1.0.0

### Major Changes

- 9674715: Split the SCIM transports: the root entry `@maroonedsoftware/scim` is now transport-free (types, schemas, filter, PATCH, projection, errors, repositories, services), and the Koa router and middleware move to the new `@maroonedsoftware/scim/koa` subpath. Behaviour is unchanged.

  The root entry also gains `hasScimScope(session, scope)` and `assertScimScope(session, scope)`, the transport-neutral scope check that `requireScimScope` now delegates to.

  **Breaking.** `@maroonedsoftware/koa`, `koa`, and `@koa/router` are now optional peer dependencies instead of a dependency plus required peers, and the router exports are no longer on the root entry. To migrate:

  ```diff
  -import { createScimRouter, requireScimScope, scimErrorMiddleware, scimContentTypeMiddleware } from '@maroonedsoftware/scim';
  +import { createScimRouter, requireScimScope, scimErrorMiddleware, scimContentTypeMiddleware } from '@maroonedsoftware/scim/koa';
  ```

  `SCIM_MEDIA_TYPE` stays on the root entry (it is no longer exported from the Koa middleware module). If `@maroonedsoftware/koa` was only arriving through this package, add it, `koa`, and `@koa/router` to your app's dependencies.

### Minor Changes

- d223dd3: Add a Fastify transport at `@maroonedsoftware/scim/fastify`: `scimRoutes(options)` is an encapsulated Fastify plugin serving the same SCIM endpoints with the same semantics as `createScimRouter` (projection, `Location` and `meta.location` against `baseUrl`, 201/204 codes, the SCIM error envelope), and `requireScimScope(scope)` is its `preHandler` guard. `fastify` and `@maroonedsoftware/fastify` are optional peers.

## 0.3.9

### Patch Changes

- Updated dependencies [b0c037e]
  - @maroonedsoftware/authentication@6.3.1

## 0.3.8

### Patch Changes

- Updated dependencies [f5414a9]
  - @maroonedsoftware/authentication@6.3.0

## 0.3.7

### Patch Changes

- Updated dependencies [ba6e34c]
  - @maroonedsoftware/authentication@6.2.0

## 0.3.6

### Patch Changes

- Updated dependencies [9485c54]
  - @maroonedsoftware/authentication@6.1.0

## 0.3.5

### Patch Changes

- Updated dependencies [bb822a2]
  - @maroonedsoftware/authentication@6.0.0
  - @maroonedsoftware/koa@4.1.1

## 0.3.4

### Patch Changes

- Updated dependencies [831cb32]
  - @maroonedsoftware/koa@4.1.0

## 0.3.3

### Patch Changes

- Updated dependencies [bf6a68e]
- Updated dependencies [46cda6c]
- Updated dependencies [0075839]
- Updated dependencies [fa8d93e]
- Updated dependencies [fa8d93e]
  - @maroonedsoftware/authentication@5.1.0
  - @maroonedsoftware/koa@4.0.0

## 0.3.2

### Patch Changes

- Updated dependencies [a0f814a]
- Updated dependencies [182ea35]
- Updated dependencies [2ff613e]
- Updated dependencies [2344d46]
- Updated dependencies [b4cfb8a]
  - @maroonedsoftware/authentication@5.0.0
  - @maroonedsoftware/koa@3.2.7

## 0.3.1

### Patch Changes

- Updated dependencies [e60c8c2]
- Updated dependencies [d544318]
- Updated dependencies [a9bf137]
  - @maroonedsoftware/authentication@4.34.0
  - @maroonedsoftware/koa@3.2.6

## 0.3.0

### Minor Changes

- b465baa: Apply `attributes` and `excludedAttributes` to SCIM responses, and strip attributes the schema
  declares `returned: 'never'`. Both parameters were parsed into `ScimListQuery` and handed to the
  repository, but nothing in the package ever applied them, and single-resource reads and writes did
  not parse them at all. `password`, declared `writeOnly` and `returned: 'never'` on the User schema,
  was returned verbatim by any repository that round-tripped what it stored.

  Adds `projectScimResource(resource, schemas, projection)` and the `ScimProjection` type, and runs
  every user and group response through it.

- 7cf4b77: Add a `baseUrl` option to `createScimRouter` so `meta.location` and the `Location` response header
  carry a real resource URI. Both were hardcoded to a root-relative `/Users/{id}`, so any deployment
  mounting the router under a prefix such as `/scim/v2` published locations that provisioning clients
  follow to a 404. RFC 7643 §3.1 wants the resource URI.

  Omitting the option keeps the previous root-relative behaviour. Also fixes the README quick start,
  which passed `userRepository`, `groupRepository`, `basePath`, and `serviceProviderConfig` — none of
  which are members of `CreateScimRouterOptions`.

### Patch Changes

- bed763e: Honour `?count=0` on the SCIM list endpoints. RFC 7644 §3.4.2.4 gives a count below 1 its own
  meaning, return no resources but still report `totalResults`, and it is the probe Okta and Entra
  make when setting up a connection. The query-string parser treated any value below 1 as unset and
  returned a full page, disagreeing with the `.search` body path, which already handled it correctly.
- f9f09f7: Carry the real reason into the SCIM error envelope. `ScimError.toScimBody()` set `detail` from the
  error's message, which is the HTTP status text, while every informative message in the package was
  attached with `.withDetails({ message })` and never serialised. Okta and Entra saw
  `"detail": "Conflict"` or `"Bad Request"` for every failure, with no indication of which attribute
  collided or was missing.

  `detail` now prefers a string `message` from `details`, falling back to the status text as before.

- 3b4a127: Guard prototype keys in the SCIM PATCH merge. `applyScimPatch` assigned attacker-controlled keys
  from the request body with plain property assignment, so a pathless `add` carrying `__proto__`
  invoked the inherited setter and reparented the patched object instead of storing an attribute.
  Merged keys are now defined as own data properties.
- cef3608: Ignore a client-supplied `id` when creating a SCIM user or group. RFC 7643 §3.1 makes `id`
  server-assigned and readOnly, but `create` previously took `payload.id` when present, so a POST
  carrying an existing record's id passed the uniqueness check and reached the repository with a
  colliding primary key.
- Updated dependencies [e1ef261]
- Updated dependencies [8a6163c]
- Updated dependencies [7b77bae]
- Updated dependencies [18c6070]
- Updated dependencies [6a0c667]
- Updated dependencies [bec7f86]
  - @maroonedsoftware/authentication@4.33.0
  - @maroonedsoftware/koa@3.2.5

## 0.2.24

### Patch Changes

- Updated dependencies [5061396]
  - @maroonedsoftware/authentication@4.32.0
  - @maroonedsoftware/koa@3.2.4

## 0.2.23

### Patch Changes

- Updated dependencies [892a28b]
- Updated dependencies [b2c37da]
- Updated dependencies [89b874f]
  - @maroonedsoftware/authentication@4.31.0
  - @maroonedsoftware/koa@3.2.3

## 0.2.22

### Patch Changes

- @maroonedsoftware/koa@3.2.2

## 0.2.21

### Patch Changes

- @maroonedsoftware/koa@3.2.1

## 0.2.20

### Patch Changes

- Updated dependencies [97a75be]
- Updated dependencies [eb7a76d]
  - @maroonedsoftware/errors@1.9.1
  - @maroonedsoftware/koa@3.2.0
  - @maroonedsoftware/authentication@4.30.11

## 0.2.19

### Patch Changes

- Updated dependencies [d0264f8]
  - @maroonedsoftware/authentication@4.30.10
  - @maroonedsoftware/koa@3.1.1

## 0.2.18

### Patch Changes

- Updated dependencies [6218dc5]
- Updated dependencies [77cded6]
- Updated dependencies [ba5e1f0]
  - @maroonedsoftware/koa@3.1.0
  - @maroonedsoftware/authentication@4.30.9

## 0.2.17

### Patch Changes

- 7587006: Update runtime dependency ranges across the workspace (injectkit ^1.7.1, zod ^4.5.4, deepmerge-ts ^8, raw-body ^4, qs ^6.16, kysely ^0.29.5, pg ^8.23, @modelcontextprotocol/sdk ^1.30, @fastify/busboy ^3.2.2, and related minors).
- Updated dependencies [7587006]
  - @maroonedsoftware/authentication@4.30.8
  - @maroonedsoftware/koa@3.0.11
  - @maroonedsoftware/logger@1.1.9

## 0.2.16

### Patch Changes

- c254784: Stop `ScimError` pinning its own prototype, so subclasses keep working `instanceof`.

  The constructor ended with `Object.setPrototypeOf(this, ScimError.prototype)`, a workaround for
  `HttpError` doing the same thing one level up. With that fixed in `@maroonedsoftware/errors`, the line
  is not just redundant — it carries the identical bug for anyone extending `ScimError`, since it
  overwrites the prototype `ServerkitError` restores from `new.target`:

  ```typescript
  class TenantScimError extends ScimError {}
  new TenantScimError(409) instanceof TenantScimError; // was false, now true
  ```

  `new ScimError(...)` and `scimError(...)` are unaffected — `new.target` already resolved to `ScimError`
  for those, which is why the workaround appeared to be doing its job.

- Updated dependencies [e2e968d]
  - @maroonedsoftware/errors@1.9.0
  - @maroonedsoftware/authentication@4.30.7
  - @maroonedsoftware/koa@3.0.10

## 0.2.15

### Patch Changes

- @maroonedsoftware/koa@3.0.9

## 0.2.14

### Patch Changes

- be035ce: Ship the MIT LICENSE file in the published package tarball, and link to it from the README.
- Updated dependencies [be035ce]
  - @maroonedsoftware/authentication@4.30.6
  - @maroonedsoftware/errors@1.8.5
  - @maroonedsoftware/koa@3.0.8
  - @maroonedsoftware/logger@1.1.8
  - @maroonedsoftware/utilities@1.11.5

## 0.2.13

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/authentication@4.30.5
  - @maroonedsoftware/errors@1.8.4
  - @maroonedsoftware/koa@3.0.7
  - @maroonedsoftware/logger@1.1.7
  - @maroonedsoftware/utilities@1.11.4

## 0.2.12

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/authentication@4.30.4
  - @maroonedsoftware/errors@1.8.3
  - @maroonedsoftware/koa@3.0.6
  - @maroonedsoftware/logger@1.1.6
  - @maroonedsoftware/utilities@1.11.3

## 0.2.11

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies [680557c]
- Updated dependencies
  - @maroonedsoftware/koa@3.0.5
  - @maroonedsoftware/authentication@4.30.3
  - @maroonedsoftware/errors@1.8.2
  - @maroonedsoftware/logger@1.1.5
  - @maroonedsoftware/utilities@1.11.2

## 0.2.10

### Patch Changes

- Ship `AGENTS.md` in the published tarball.

  Each package now carries an `AGENTS.md` alongside its `README.md`: a machine-oriented guide for AI
  coding agents covering the full export surface, canonical wiring, package-specific rules, and the
  non-obvious failure modes. Adding it to the `files` array means a downstream agent finds it in
  `node_modules` without a network round-trip.

  No runtime code changed.

- Updated dependencies
  - @maroonedsoftware/authentication@4.30.2
  - @maroonedsoftware/errors@1.8.1
  - @maroonedsoftware/koa@3.0.4
  - @maroonedsoftware/logger@1.1.4
  - @maroonedsoftware/utilities@1.11.1

## 0.2.9

### Patch Changes

- @maroonedsoftware/koa@3.0.3

## 0.2.8

### Patch Changes

- @maroonedsoftware/koa@3.0.2

## 0.2.7

### Patch Changes

- @maroonedsoftware/authentication@4.30.1
- @maroonedsoftware/koa@3.0.1

## 0.2.6

### Patch Changes

- Updated dependencies [5e72484]
  - @maroonedsoftware/koa@3.0.0

## 0.2.5

### Patch Changes

- @maroonedsoftware/koa@2.8.2

## 0.2.4

### Patch Changes

- Updated dependencies [c8b0db5]
  - @maroonedsoftware/authentication@4.30.0
  - @maroonedsoftware/koa@2.8.1

## 0.2.3

### Patch Changes

- Updated dependencies [df1a520]
  - @maroonedsoftware/koa@2.8.0

## 0.2.2

### Patch Changes

- Updated dependencies [dc2a24b]
  - @maroonedsoftware/koa@2.7.1

## 0.2.1

### Patch Changes

- de7fef3: **Breaking (koa):** the parsed request body is now assigned to `ctx.parsedBody` instead of `ctx.body`.

  In Koa, `ctx.body` is the _response_ body. Writing the parsed request payload there caused it to be echoed back to the client on any handler path that returned without overwriting `ctx.body` (e.g. an early return, a 204, or a validate-then-fall-through). `bodyParserMiddleware` now writes the parsed value to the new `ctx.parsedBody` field (raw bytes remain on `ctx.rawBody`), leaving `ctx.body` solely for the response.

  Migration: read request input from `ctx.parsedBody` instead of `ctx.body` in route handlers:

  ```diff
  - const body = ctx.body as CreateUserDto;
  + const body = ctx.parsedBody as CreateUserDto;
  ```

  `scim`: the internal `takeRequestBody` helper now reads `ctx.parsedBody`; no public API change.

- Updated dependencies [de7fef3]
- Updated dependencies [f83e58e]
  - @maroonedsoftware/koa@2.7.0
  - @maroonedsoftware/authentication@4.29.1

## 0.2.0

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
  - @maroonedsoftware/authentication@4.29.0
  - @maroonedsoftware/errors@1.8.0
  - @maroonedsoftware/koa@2.6.0
  - @maroonedsoftware/utilities@1.11.0

## 0.1.34

### Patch Changes

- Updated dependencies [b00d9b4]
  - @maroonedsoftware/errors@1.7.1
  - @maroonedsoftware/authentication@4.28.3
  - @maroonedsoftware/koa@2.5.1

## 0.1.33

### Patch Changes

- b759188: Bump shared runtime dependencies: `injectkit` to `^1.6.0` across packages, plus package-specific bumps to `zxcvbn-ts` (authentication), `@slack/web-api` (slack), `mime-types` (storage), and `prettier` (permissions-dsl).
- Updated dependencies [b759188]
- Updated dependencies [b759188]
  - @maroonedsoftware/authentication@4.28.2
  - @maroonedsoftware/logger@1.1.2
  - @maroonedsoftware/koa@2.5.0

## 0.1.32

### Patch Changes

- @maroonedsoftware/koa@2.4.5
- @maroonedsoftware/authentication@4.28.1

## 0.1.31

### Patch Changes

- @maroonedsoftware/koa@2.4.4

## 0.1.30

### Patch Changes

- @maroonedsoftware/koa@2.4.3

## 0.1.29

### Patch Changes

- @maroonedsoftware/koa@2.4.2

## 0.1.28

### Patch Changes

- @maroonedsoftware/koa@2.4.1

## 0.1.27

### Patch Changes

- Updated dependencies [950477d]
  - @maroonedsoftware/koa@2.4.0

## 0.1.26

### Patch Changes

- Updated dependencies [3422e87]
- Updated dependencies [3422e87]
  - @maroonedsoftware/authentication@4.28.0
  - @maroonedsoftware/koa@2.3.0

## 0.1.25

### Patch Changes

- @maroonedsoftware/koa@2.2.16

## 0.1.24

### Patch Changes

- Updated dependencies [d5ccf3c]
  - @maroonedsoftware/utilities@1.10.0
  - @maroonedsoftware/koa@2.2.15
  - @maroonedsoftware/authentication@4.27.2

## 0.1.23

### Patch Changes

- Updated dependencies [7503069]
  - @maroonedsoftware/utilities@1.9.0
  - @maroonedsoftware/authentication@4.27.1
  - @maroonedsoftware/koa@2.2.14

## 0.1.22

### Patch Changes

- Updated dependencies [de017e6]
  - @maroonedsoftware/authentication@4.27.0
  - @maroonedsoftware/koa@2.2.13

## 0.1.21

### Patch Changes

- Updated dependencies [b9f1766]
  - @maroonedsoftware/authentication@4.26.0
  - @maroonedsoftware/koa@2.2.12

## 0.1.20

### Patch Changes

- Updated dependencies [3459c07]
  - @maroonedsoftware/authentication@4.25.0
  - @maroonedsoftware/koa@2.2.11

## 0.1.19

### Patch Changes

- Updated dependencies [700284a]
  - @maroonedsoftware/authentication@4.24.0
  - @maroonedsoftware/koa@2.2.10

## 0.1.18

### Patch Changes

- Updated dependencies [cc1164e]
  - @maroonedsoftware/authentication@4.23.0
  - @maroonedsoftware/koa@2.2.9

## 0.1.17

### Patch Changes

- Updated dependencies [09f3f3b]
  - @maroonedsoftware/authentication@4.22.2
  - @maroonedsoftware/koa@2.2.8

## 0.1.16

### Patch Changes

- Updated dependencies [d494e15]
  - @maroonedsoftware/utilities@1.8.0
  - @maroonedsoftware/authentication@4.22.1
  - @maroonedsoftware/koa@2.2.7

## 0.1.15

### Patch Changes

- Updated dependencies [7629ec6]
  - @maroonedsoftware/authentication@4.22.0
  - @maroonedsoftware/koa@2.2.6

## 0.1.14

### Patch Changes

- a167ee3: Bump runtime dependencies (notably `injectkit` to 1.4.1) and relax the pgboss job registration type guard so it accepts the updated `Identifier` shape.
- Updated dependencies [a167ee3]
  - @maroonedsoftware/authentication@4.21.2
  - @maroonedsoftware/koa@2.2.5
  - @maroonedsoftware/logger@1.1.1

## 0.1.13

### Patch Changes

- Updated dependencies [db65060]
  - @maroonedsoftware/authentication@4.21.1
  - @maroonedsoftware/koa@2.2.4

## 0.1.12

### Patch Changes

- 108c1d4: Cross-package security and correctness audit.
  - **authentication**: `JwtAuthenticationIssuer.parse` now receives both the raw `token` and the decoded `payload` (was just `payload`) — implementations **must** verify the signature against trusted key material because the payload is unverified. `JwtProvider` accepts an optional `pemPublicKey` and now verifies tokens with the public key (derived from the private PEM when not supplied) so verification paths never have to hold the signing key. `updateSession` resets `expiresAt` to `now + expiration` (absolute) instead of stacking it on top of the existing expiry — a chatty client can no longer extend a session past its configured lifetime. FIDO assertion verification rejects factors that are missing their replay counter instead of silently degrading to "no counter check". Magic-link redirect HTML now embeds the URL via `JSON.stringify` so the assignment string cannot be escaped. Authorization-header parsing splits on the first space only, preserving multi-token credentials such as `Digest username="…", nonce="…"`.
  - **encryption**: `EncryptionProvider.createKey` is now `async` and derives keys with **Argon2id** (the OWASP-recommended memory-hard KDF, shared with `Argon2idPasswordHashProvider` via the new `ARGON2ID_DEFAULTS` export) instead of PBKDF2-HMAC-SHA512 at 65 535 iterations. Callers must `await` and any keys previously derived from a passphrase will no longer match — re-derive and re-encrypt. The per-id lock chain inside `InMemoryKmsProvider` was rewritten with `async`/`await`, fixing a `prev.then(fn, fn)` bug that broke serialisation when a queued operation rejected. Removed an unreachable `KeyRetiredError` guard on the encrypt path. `kms/in-memory.kms.provider.ts` renamed to `kms/in.memory.kms.provider.ts` to match the project's dot-separated filename convention — deep imports must update the path.
  - **errors**: The `@OnError` decorator now **rethrows** the original error after invoking the handler. Handlers that map errors continue to work (they throw their replacement, which short-circuits the rethrow); handlers that only logged and swallowed will start propagating errors. `isPostgresError` is stricter — it requires `code` to be a string in the 5-character SQLSTATE shape, so generic Node errors (`ENOENT`, axios errors with a `code`, etc.) are no longer mis-routed through the Postgres mapper.
  - **appconfig**: `AppConfigProviderGcpSecrets.getSecret` now throws a `ServerkitError` (with the original error attached as `cause` and `secretId` / `projectId` in `internalDetails`) when Secret Manager rejects, instead of silently substituting `''` and booting the service with empty passwords / API keys. `canParse` resets the regex's `lastIndex` before testing, fixing a stateful-`/g`-flag bug that returned `false` for matching strings on subsequent calls. `AppConfigBuilder.build()` now returns an empty config when no sources are registered instead of crashing on `deepmerge()` of zero arguments. Added a workspace dependency on `@maroonedsoftware/errors`.
  - **jobbroker**: `PgBossJobRunner` now `await`s `pgboss.work(...)` and wraps the per-batch job execution in `Promise.allSettled`, so pg-boss no longer marks a batch complete before the jobs have actually finished. Each job in a batch now resolves its own `Job` instance from the DI container, matching the documented "resolved for each execution" contract.
  - **koa**: `requireSignature` middleware compares HMAC digests with `crypto.timingSafeEqual` (with a length guard for missing/short signatures) instead of `!==`, removing a timing-attack vector on webhook signatures.
  - **scim**: `ScimUserService` and `ScimGroupService` use Luxon `DateTime.utc().toISO()` for `meta.created` / `meta.lastModified` instead of native `Date#toISOString()`, matching the project-wide Luxon convention.

- Updated dependencies [108c1d4]
  - @maroonedsoftware/authentication@4.21.0
  - @maroonedsoftware/errors@1.7.0
  - @maroonedsoftware/koa@2.2.3

## 0.1.11

### Patch Changes

- @maroonedsoftware/koa@2.2.2

## 0.1.10

### Patch Changes

- Updated dependencies [8232ee3]
  - @maroonedsoftware/authentication@4.20.0
  - @maroonedsoftware/koa@2.2.1

## 0.1.9

### Patch Changes

- Updated dependencies [b506f37]
  - @maroonedsoftware/authentication@4.19.0
  - @maroonedsoftware/koa@2.2.0

## 0.1.8

### Patch Changes

- @maroonedsoftware/authentication@4.18.1
- @maroonedsoftware/koa@2.1.21

## 0.1.7

### Patch Changes

- Updated dependencies [d84fc17]
  - @maroonedsoftware/authentication@4.18.0
  - @maroonedsoftware/koa@2.1.20

## 0.1.6

### Patch Changes

- Updated dependencies [e840690]
- Updated dependencies [b6e5df2]
  - @maroonedsoftware/authentication@4.17.0
  - @maroonedsoftware/koa@2.1.19

## 0.1.5

### Patch Changes

- Updated dependencies [0825138]
- Updated dependencies [2ec28e2]
- Updated dependencies [92b1420]
  - @maroonedsoftware/authentication@4.16.0
  - @maroonedsoftware/koa@2.1.18

## 0.1.4

### Patch Changes

- Updated dependencies [54dbb7c]
  - @maroonedsoftware/authentication@4.15.0
  - @maroonedsoftware/koa@2.1.17

## 0.1.3

### Patch Changes

- Updated dependencies [f8a0156]
  - @maroonedsoftware/authentication@4.14.0
  - @maroonedsoftware/koa@2.1.16

## 0.1.2

### Patch Changes

- Updated dependencies [47c201a]
- Updated dependencies [4f12151]
  - @maroonedsoftware/authentication@4.13.0
  - @maroonedsoftware/koa@2.1.15

## 0.1.1

### Patch Changes

- Updated dependencies [33fa7b0]
  - @maroonedsoftware/authentication@4.12.0
  - @maroonedsoftware/koa@2.1.14

## 0.1.0

### Minor Changes

- c5f98a6: Add `@maroonedsoftware/scim`, a SCIM 2.0 (RFC 7643/7644) server toolkit. Ships User, Group, and EnterpriseUser schemas, a typed filter parser, a PATCH applier, the SCIM error envelope, abstract `ScimUserRepository` / `ScimGroupRepository` contracts, and a `createScimRouter` factory that mounts the standard `/Users`, `/Groups`, `/Schemas`, `/ResourceTypes`, and `/ServiceProviderConfig` endpoints. Endpoint authentication integrates with `@maroonedsoftware/authentication` via a `requireScimScope(scope)` guard.
