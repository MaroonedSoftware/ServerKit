# AGENTS.md — @maroonedsoftware/scim

Machine-oriented guide for AI agents. Human prose and long-form examples live in [README.md](./README.md).
Repo-wide conventions live in the [root AGENTS.md](../../AGENTS.md).

## Purpose

A SCIM 2.0 (RFC 7643 / 7644) server toolkit: the core schemas (User, Group, EnterpriseUser), the
discovery endpoints, a full filter grammar with a typed AST, a PATCH-op applier with value-path
support, the SCIM error envelope, and abstract repositories you implement. The root entry is
transport-free; the transports that mount all of it live at `@maroonedsoftware/scim/koa` (a Koa
router) and `@maroonedsoftware/scim/fastify` (a Fastify plugin).

Reach for this when an enterprise customer needs directory-driven user provisioning from Okta, Entra
ID, or similar. Do **not** expect a datastore or an identity model — you implement
`ScimUserRepository` and `ScimGroupRepository` over your own tables, and the filter arrives as a
parsed AST for you to translate.

## Install

```bash
pnpm add @maroonedsoftware/scim
# plus, for the Koa transport:
pnpm add @maroonedsoftware/koa koa @koa/router
# or, for the Fastify transport:
pnpm add @maroonedsoftware/fastify fastify
```

Optional peers: `@maroonedsoftware/koa`, `@koa/router` (only for `/koa`);
`@maroonedsoftware/fastify`, `fastify` (only for `/fastify`). Runtime
dependencies: `@maroonedsoftware/authentication`, `@maroonedsoftware/errors`,
`@maroonedsoftware/logger`, `injectkit`, `luxon`.

## Position in the graph

- **Depends on:** `authentication`, `errors`, `logger`. `koa` and `fastify` are
  optional peers.
- **Depended on by:** nothing internal.
- **Subpath exports:** `@maroonedsoftware/scim/koa` (router and Koa middleware) and
  `@maroonedsoftware/scim/fastify` (route plugin and `onRequest` guard). The root entry
  never imports a framework, following the optional-peer + subpath pattern in the root AGENTS.md.

## API surface

### Resource types

| Export                                                                   | Kind                 | Notes                                                                                   |
| ------------------------------------------------------------------------ | -------------------- | --------------------------------------------------------------------------------------- |
| `ScimCommonAttributes`                                                   | interface            | `id`, `externalId`, `schemas`, `meta` — the base every resource extends.                |
| `ScimMeta`                                                               | interface            | `resourceType`, `created`, `lastModified`, `location`, `version`.                       |
| `ScimUser`                                                               | interface            | `extends ScimCommonAttributes`. Plus `ScimUserName`, `ScimAddress`, `ScimUserGroupRef`. |
| `ScimGroup`                                                              | interface            | `extends ScimCommonAttributes`. Plus `ScimGroupMember`.                                 |
| `ScimEnterpriseUser`                                                     | interface            | The enterprise extension.                                                               |
| `ScimMultiValuedAttribute<TValue>`                                       | interface            | Emails, phone numbers, and the rest.                                                    |
| `ScimListResponse<TResource>` / `ListResponseSchema`                     | interface / constant | The list envelope.                                                                      |
| `ScimPatchOp` / `ScimPatchRequest` / `ScimPatchOpKind` / `PatchOpSchema` | —                    | The PATCH request shape.                                                                |

### Schemas and discovery

| Export                                                                                                             | Kind       | Notes                                                      |
| ------------------------------------------------------------------------------------------------------------------ | ---------- | ---------------------------------------------------------- |
| `userSchema`, `groupSchema`, `enterpriseUserSchema`                                                                | constants  | `ScimSchema` definitions served by `/Schemas`.             |
| `coreSchemas`                                                                                                      | constant   | All three together.                                        |
| `userResourceType`, `groupResourceType`                                                                            | constants  | `ScimResourceType` definitions served by `/ResourceTypes`. |
| `UserSchemaId`, `GroupSchemaId`, `EnterpriseUserSchemaId`, `ResourceTypeSchemaId`, `ServiceProviderConfigSchemaId` | constants  | URN identifiers.                                           |
| `ScimSchema`, `ScimAttributeDefinition`, `ScimResourceType`                                                        | interfaces | Schema metadata shapes.                                    |
| `buildServiceProviderConfig`                                                                                       | function   | Builds the `/ServiceProviderConfig` document.              |
| `ScimServiceProviderConfig` / `ScimServiceProviderConfigOptions` / `ScimAuthenticationScheme`                      | interfaces | —                                                          |

### Filter

| Export                        | Kind     | Shape                                                                               | Notes                               |
| ----------------------------- | -------- | ----------------------------------------------------------------------------------- | ----------------------------------- |
| `parseScimFilter`             | function | `(input: string) => ScimFilterNode`                                                 | The full RFC 7644 §3.4.2.2 grammar. |
| `ScimFilterNode`              | type     | `ScimFilterComparison \| ScimFilterLogical \| ScimFilterNot \| ScimFilterValuePath` | The AST.                            |
| `ScimComparisonOperator`      | type     | `eq`, `ne`, `co`, `sw`, `ew`, `gt`, `ge`, `lt`, `le`, `pr`                          | —                                   |
| `ScimLogicalOperator`         | type     | `and`, `or`                                                                         | —                                   |
| `ScimToken` / `ScimTokenKind` | type     | Tokenizer output                                                                    | —                                   |

### PATCH

| Export           | Kind     | Shape                         | Notes                                                                               |
| ---------------- | -------- | ----------------------------- | ----------------------------------------------------------------------------------- |
| `applyScimPatch` | function | `(resource, ops) => resource` | `add` / `replace` / `remove`, including value-path filters and URN-qualified paths. |

### Errors

| Export            | Kind       | Shape                                                       | Notes                                                                                                                                                                  |
| ----------------- | ---------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ScimError`       | class      | `extends HttpError`                                         | So `errorMiddleware` already understands it.                                                                                                                           |
| `scimError`       | function   | `(status, scimType?, statusText?) => ScimError`             | The factory to use. The third argument is the HTTP status text; put the operator-facing reason on `.withDetails({ message })`, which `toScimBody` renders as `detail`. |
| `IsScimError`     | type guard | —                                                           | —                                                                                                                                                                      |
| `ScimErrorType`   | type       | `'invalidFilter'`, `'insufficientScope'`, `'mutability'`, … | RFC 7644 §3.12 `scimType` values.                                                                                                                                      |
| `ScimErrorSchema` | constant   | The error envelope URN                                      | —                                                                                                                                                                      |

### Repositories and services

| Export                                                                | Kind           | Notes                                                                                                                                               |
| --------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ScimUserRepository`                                                  | abstract class | Implement over your datastore.                                                                                                                      |
| `ScimGroupRepository`                                                 | abstract class | Implement over your datastore.                                                                                                                      |
| `ScimListQuery`                                                       | interface      | `{ filter?: ScimFilterNode; startIndex; count; sortBy?; sortOrder?; attributes?; excludedAttributes? }` — **the parsed AST**, never the raw string. |
| `projectScimResource`                                                 | function       | `(resource, schemas: ScimSchema[], projection?) => resource` — applies `attributes` / `excludedAttributes` and strips `returned: 'never'`.          |
| `ScimProjection`                                                      | interface      | `{ attributes?: string[]; excludedAttributes?: string[] }`                                                                                          |
| `ScimListResult<TResource>`                                           | interface      | `{ resources; totalResults }` — `totalResults` is the **filter-matching total**, not the page size.                                                 |
| `ScimSortOrder`                                                       | type           | `'ascending' \| 'descending'`                                                                                                                       |
| `ScimUserService` / `ScimGroupService` / `ScimServiceProviderService` | class          | Sit between the router and the repositories.                                                                                                        |
| `ScimServices`                                                        | interface      | `{ userService; groupService; serviceProviderService }`                                                                                             |
| `ScimServicesResolver<TRequest>`                                      | type           | `(request: TRequest) => ScimServices \| Promise<ScimServices>`                                                                                      |
| `ScimServiceSource<TRequest>`                                         | type           | Either the three services or `resolveServices`, never both.                                                                                         |
| `ScimEndpointSettings`                                                | interface      | `{ maxResults?; baseUrl? }`                                                                                                                         |
| `ScimEndpointOptions<TRequest>`                                       | type           | `ScimServiceSource<TRequest> & ScimEndpointSettings`, the options every transport shares.                                                           |

### Scope helpers and media type (root)

| Export            | Kind     | Shape                                      | Notes                                                                                                                                                                  |
| ----------------- | -------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hasScimScope`    | function | `(session \| undefined, scope) => boolean` | Reads `session.claims.scimScopes`, else the session's delegated scopes (`getSessionScopes`: an API key's or OAuth grant's); `*` grants everything; a non-array denies. |
| `assertScimScope` | function | `(session \| undefined, scope) => void`    | Throws `ScimError` 401 (with `WWW-Authenticate`) for a missing/invalid session, 403 `insufficientScope` otherwise. Every transport's `requireScimScope` calls it.      |
| `SCIM_MEDIA_TYPE` | constant | `'application/scim+json'`                  | —                                                                                                                                                                      |

### Koa transport (`@maroonedsoftware/scim/koa`)

| Export                      | Kind     | Shape                                                                                                                         | Notes                                                                                                                                              |
| --------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scimErrorMiddleware`       | function | `() => ServerKitMiddleware`                                                                                                   | **Replaces** `errorMiddleware()` on the SCIM mountpoint.                                                                                           |
| `scimContentTypeMiddleware` | function | `() => ServerKitMiddleware`                                                                                                   | Enforces `application/scim+json`.                                                                                                                  |
| `requireScimScope`          | function | `(scope: string) => ServerKitRouterMiddleware`                                                                                | Reads `ctx.authenticationSession.claims.scimScopes`, else its delegated scopes. `*` grants everything.                                             |
| `createScimRouter`          | function | `(options: CreateScimRouterOptions) => Router<unknown, ServerKitContext>`                                                     | Mounts every endpoint below.                                                                                                                       |
| `CreateScimRouterOptions`   | type     | `{ userService, groupService, serviceProviderService } \| { resolveServices }`, plus `{ routeGuards, maxResults?, baseUrl? }` | `maxResults` defaults to the service-provider config's `filter.maxResults`, then 200. Set `baseUrl` whenever the router is mounted under a prefix. |
| `fromRequestContainer`      | function | `(ctx: ServerKitContext) => ScimServices`                                                                                     | A `resolveServices` taking the three services from `ctx.container`.                                                                                |

Endpoints mounted: `GET|POST /Users`, `GET|PUT|PATCH|DELETE /Users/:id`, `POST /Users/.search`, the
same six plus `.search` for `/Groups`, and `GET /Schemas`, `/Schemas/:id`, `/ResourceTypes`,
`/ResourceTypes/:id`, `/ServiceProviderConfig`.

### Fastify transport (`@maroonedsoftware/scim/fastify`)

| Export                 | Kind     | Shape                                                                                                                         | Notes                                                                                                                                                                                   |
| ---------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scimRoutes`           | function | `(options: ScimRoutesOptions) => FastifyPluginAsync`                                                                          | Encapsulated plugin mounting the same endpoints as `createScimRouter`, with a scoped SCIM error handler, a scoped SCIM 404 (under a prefix), and `application/scim+json` body handling. |
| `ScimRoutesOptions`    | type     | `{ userService, groupService, serviceProviderService } \| { resolveServices }`, plus `{ routeGuards, maxResults?, baseUrl? }` | `routeGuards` are `preHandlerAsyncHookHandler`s. Same `maxResults` / `baseUrl` semantics as Koa.                                                                                        |
| `fromRequestContainer` | function | `(request: FastifyRequest) => ScimServices`                                                                                   | A `resolveServices` taking the three services from `request.container`.                                                                                                                 |
| `requireScimScope`     | function | `(scope: string) => onRequestAsyncHookHandler`                                                                                | Reads `request.authenticationSession.claims.scimScopes`, else its delegated scopes, via `assertScimScope`. `*` grants everything.                                                       |

## Canonical usage

```typescript
import {
  ScimUserService,
  ScimGroupService,
  ScimServiceProviderService,
  ScimUserRepository,
  type ScimListQuery,
  type ScimListResult,
  type ScimUser,
} from '@maroonedsoftware/scim';
import { createScimRouter, requireScimScope, scimErrorMiddleware } from '@maroonedsoftware/scim/koa';

class PostgresScimUserRepository extends ScimUserRepository {
  async list(query: ScimListQuery): Promise<ScimListResult<ScimUser>> {
    // query.filter is a parsed AST — translate it to SQL
    const where = compileFilter(query.filter);
    const [rows, total] = await Promise.all([this.db.page(where, query.startIndex, query.count), this.db.count(where)]);
    return { resources: rows.map(toScimUser), totalResults: total };
  }
  // …the rest of the abstract methods
}

const router = createScimRouter({
  userService: new ScimUserService(userRepository, logger),
  groupService: new ScimGroupService(groupRepository, logger),
  serviceProviderService: new ScimServiceProviderService(config),
  routeGuards: [requireScimScope('scim:write')],
  baseUrl: 'https://api.example.com/scim/v2',
});

// SCIM mountpoint — note scimErrorMiddleware, not errorMiddleware
app.use(scimErrorMiddleware());
app.use(serverKitContextMiddleware(container));
app.use(authenticationMiddleware());
app.use(router.routes()).use(router.allowedMethods());
```

On Fastify, with the same services and repositories:

```typescript
import { requireScimScope, scimRoutes } from '@maroonedsoftware/scim/fastify';

// After builder.setup(...); setupPlugins() installs the ServerKit stack (error, context,
// body parser, authentication) the SCIM routes rely on.
builder.setupPlugins().setupRoutes([
  {
    prefix: '/scim/v2',
    plugin: scimRoutes({
      userService: new ScimUserService(userRepository, logger),
      groupService: new ScimGroupService(groupRepository, logger),
      serviceProviderService: new ScimServiceProviderService(config),
      routeGuards: [requireScimScope('scim:write')],
      baseUrl: 'https://api.example.com/scim/v2',
    }),
  },
]);
```

## Rules for generated code

- Import transports from their subpath (`/koa`, `/fastify`), never expect them on the root entry.
- Koa: use `scimErrorMiddleware()` on the SCIM mountpoint instead of `errorMiddleware()`. SCIM has its
  own error envelope, and the default middleware renders the ServerKit one.
- Koa: the mountpoint still needs `serverKitContextMiddleware` and `authenticationMiddleware`, in
  that order, before the router.
- Fastify: register `scimRoutes` as a route plugin after the ServerKit plugin stack, under a
  prefix, and do not wrap it in `fastify-plugin` — its error and not-found handlers must stay
  scoped to the SCIM routes.
- Translate `query.filter` — the AST — into your datastore's query language. You never see the raw
  filter string, which is the point.
- Return the **filter-matching total** in `ScimListResult.totalResults`, not the page length.
  Provisioning clients paginate on it, and a wrong value makes Okta or Entra loop or truncate.
- Populate `claims.scimScopes` (a string array) when minting the bearer session, or give the
  `ApiKeyService` key (or OAuth grant) the scope, which the guard reads when `scimScopes` is absent.
  Otherwise every request gets a 403.
- Honour `count: 0` by returning an empty `Resources` array with the real `totalResults`, per RFC
  7644 §3.4.2.4. The router already parses it that way from both the query string and a `.search`
  body; a repository that treats `0` as "unset" breaks the count probe Okta and Entra make on
  connection setup.
- Honour `startIndex` as **1-based**, per RFC 7644 §3.4.2.4. Off-by-one here silently skips or
  repeats the first record.
- Apply PATCH with `applyScimPatch` rather than hand-rolling op semantics — value-path filters
  (`emails[type eq "work"].value`) are easy to get subtly wrong.
- Throw `scimError(status, scimType, statusText).withDetails({ message })` with the right RFC 7644
  §3.12 `scimType`. Clients branch on `scimType`, and `toScimBody` renders `details.message` as the
  envelope's `detail` (falling back to the status text), which is what an operator reads in Okta or
  Entra when provisioning fails.
- Serve `/Schemas`, `/ResourceTypes`, and `/ServiceProviderConfig`. Provisioning clients call them
  during setup and fail the connection without them.

## Gotchas

- **`remove` with a `value` removes the listed elements, not the attribute.** RFC 7644 gives `value`
  no meaning on `remove`, but Entra ID's default group sync sends
  `{ op: 'Remove', path: 'members', value: [{ value: id }] }` for one member. Ids the attribute does
  not hold are ignored, and an empty array removes nothing. Omit `value` to clear the attribute.
- **`applyScimPatch` knows the bundled schemas, and only those.** For User, Group, and Enterprise
  User attributes, names are case-insensitive and stored in schema spelling, `"True"` / `"False"`
  become booleans where the schema says boolean, and `eq` / `ne` in a value path ignore case unless
  the attribute is `caseExact`. A custom extension's attributes are matched exactly as sent.
- **A PATCH path has at most 10 dotted segments** after its schema URN, and at most 512 characters in
  all, a value-path filter included. The length limit also covers each key of a pathless `value`. Past
  either limit is a 400 `invalidPath`. To remove many members, send them as `value`, not as one long
  `members[value eq … or …]` path.
- **Request-scoped repositories need `resolveServices`.** Services handed in as instances are built
  once, when the routes are mounted, so their repositories cannot see a request's transaction or
  tenant. Pass `resolveServices` instead (`fromRequestContainer` resolves the three services from
  the request's scoped container); it runs after the route guards, once per request.
- **`scimScopes` wins over delegated scopes.** When a session carries `claims.scimScopes`, the
  guard reads only that and ignores the key's or grant's scopes, even if they would grant more.

- **`requireScimScope` grants everything on a `*` scope.** A session minted with
  `scimScopes: ['*']` bypasses every per-route check. Convenient in development, dangerous if it
  reaches a production token.
- **Missing or malformed `scimScopes` is a 403, not a 500.** A non-array value (a string, say) fails
  the `Array.isArray` check and denies, so a config mistake looks like a permissions problem.
- **`routeGuards` is required, and an empty list throws.** An omitted option used to mount account
  creation and deletion open to anyone. Pass `routeGuards: 'none'` only when a proxy or an outer
  middleware authenticates the mountpoint.
- **Fastify guards run before the body is parsed**, as `onRequest` hooks. A guard that reads
  `request.body` sees `undefined`; put that check in the service.
- **`routeGuards` applies to every route uniformly**, including the discovery endpoints. There is no
  per-route scope distinction built in — `requireScimScope('users:read')` in `routeGuards` also
  gates `/Groups` and `/ServiceProviderConfig`. For finer control, mount more than one router.
- **`.search` endpoints exist because filters outgrow a query string.** `POST /Users/.search` takes
  the same parameters in the body. Provisioning clients use it for large filters; omitting it means
  those requests 404.
- **`maxResults` has a three-level fallback**: the option, then the service-provider config's
  `filter.maxResults`, then 200. A client asking for more is capped silently.
- **`ScimError extends HttpError`**, so it flows through the standard ServerKit error path as well —
  but only `scimErrorMiddleware` (Koa) or the error handler inside `scimRoutes` (Fastify) renders
  the SCIM envelope.
- **Fastify's SCIM 404 needs a prefix.** Fastify allows one not-found handler per prefix, and the
  ServerKit `errorPlugin` already owns `/`. `scimRoutes` only installs its SCIM 404 when the plugin
  is registered with a prefix; mounted at the root, unknown paths get the app's ServerKit 404.
- **Fastify body parsing depends on the stack.** Under ServerKit, `bodyParserPlugin` reads
  `application/scim+json` through its default `application/*+json` mapping, gated by each route's
  `config.body`; `scimRoutes` only registers its own scoped parser when Fastify's built-in JSON
  parser is still installed (a plain Fastify app).
- **Never call `Object.setPrototypeOf` in a `ScimError` subclass constructor.** `ServerkitError`
  restores the prototype from `new.target`, which is already the right class; pinning it to a fixed
  one overwrites that and breaks `instanceof` for anything that subclasses yours. `ScimError` used
  to carry such a line as a workaround for the same bug in `HttpError`; both are gone.
- **The body parser accepts both `application/scim+json` and `application/json`.** Real clients send
  the former; being lenient avoids a class of integration failures, but it means
  `scimContentTypeMiddleware` is what actually enforces the media type if you want strictness.
- **`schemas` on a resource is a required array of URNs**, not decoration. Omitting the enterprise
  URN on a user with enterprise attributes makes clients ignore them.
- **`meta.location` needs `baseUrl` to be right.** The services assign a root-relative
  `/Users/{id}`, because they cannot know where the router is mounted. `createScimRouter` rewrites
  it (and the `Location` header) against `options.baseUrl`; without that option a deployment under
  `/scim/v2` emits URIs that provisioning clients then follow to a 404.
- **Responses are projected by the router, not the repository.** `createScimRouter` runs every user
  and group response through `projectScimResource`, which applies `attributes` /
  `excludedAttributes` and strips attributes the schema declares `returned: 'never'`. A repository
  that stores and returns `password` verbatim is therefore safe on the wire — but do not rely on
  that if you serve resources through your own routes, and prefer not to store it at all.

## Working inside this package

```
src/
  index.ts                 Root barrel (transport-free; re-exports every core folder's index)
  koa.ts                   `/koa` subpath barrel
  scim.media.type.ts       SCIM_MEDIA_TYPE
  types/                   scim.meta, scim.user, scim.group, list.response, patch.op
  schemas/                 user, group, enterprise.user, resource.type,
                           service.provider.config, schema.types
  filter/                  filter.tokenizer, filter.parser, filter.ast
  patch/                   patch.applier, patch.attributes (schema lookup and URN splitting; internal)
  errors/                  scim.error
  repositories/            scim.user.repository, scim.group.repository, repository.types
  services/                scim.user.service, scim.group.service, scim.service.provider.service
  scope/                   scim.scope (hasScimScope, assertScimScope)
  http/                    scim.endpoints (route table), scim.error.render — internal, shared by
                           every transport, not exported from any entry
  koa/                     scim.koa.router, scim.error.middleware, scim.content.type.middleware,
                           require.scim.scope.middleware
  fastify.ts               `/fastify` subpath barrel
  fastify/                 scim.fastify.routes, require.scim.scope.hook
```

Core folders have their own `index.ts`; the root barrel re-exports those. A transport is a thin
mapping of `createScimRouteTable` (`src/http/scim.endpoints.ts`) onto its framework plus
`renderScimError` for the envelope, so endpoint semantics change in one place. Tests are in `tests/`,
mirroring `src/`.

Invariants a change must not break:

- Repositories receive the **parsed AST**, never the raw filter string. That is what keeps backend
  translation the only concern a consumer has.
- `totalResults` is the filter-matching total. Provisioning clients' pagination depends on it.
- `startIndex` is 1-based throughout, and `count: 0` means "none, but tell me the total".
- The SCIM error envelope (`ScimErrorSchema`, `scimType`, `detail`) is a wire contract with Okta,
  Entra ID, and every other provisioning client. It is not ServerKit's error shape.
- The filter grammar and the PATCH value-path semantics follow RFC 7644. Divergence shows up as an
  integration failure at a customer, not as a test failure here.
- The root entry (`src/index.ts` and everything it reaches) never imports a framework. Koa code
  lives under `src/koa/` and is reachable only through `src/koa.ts`, Fastify code under
  `src/fastify/` through `src/fastify.ts`; check `dist/index.js` after a
  build if in doubt.

User-visible changes need a changeset in `.changeset/`.
