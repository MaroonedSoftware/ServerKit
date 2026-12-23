# AGENTS.md — @maroonedsoftware/slack

Machine-oriented guide for AI agents. Human prose and long-form examples live in [README.md](./README.md).
Repo-wide conventions live in the [root AGENTS.md](../../AGENTS.md).

## Purpose

A Slack dispatcher for ServerKit: signature verification as a policy, DI-registered handler maps for
events, slash commands, and interactive payloads, a `SlackClient` over `@slack/web-api`, and an
optional adapter that binds it all to the channel-agnostic `@maroonedsoftware/comms` router.

Reach for the native handler maps when you want Slack-specific richness (Block Kit modals,
`view_submission`). Reach for `./comms` when you want one bot that also runs on Discord, Telegram,
and WhatsApp. The two coexist: `./comms` normalises the common cases and leaves the rest on the
native maps.

## Install

```bash
pnpm add @maroonedsoftware/slack
pnpm add @maroonedsoftware/comms   # only for the ./comms adapter
pnpm add @maroonedsoftware/cache   # only for idempotency
```

Runtime dependencies: `@maroonedsoftware/errors`, `@maroonedsoftware/logger`,
`@maroonedsoftware/policies`, `@slack/web-api`, `injectkit`, `luxon`. Optional peers:
`@maroonedsoftware/comms`, `@maroonedsoftware/cache`.

## Position in the graph

- **Depends on:** `errors`, `logger`, `policies`. `comms` and `cache` are **optional** peers.
- **Depended on by:** nothing internal.
- **Subpath exports:**
  - `.` — config, errors, signature verification, handler maps, dispatcher, client.
  - `./comms` — the adapter. Pulls in `@maroonedsoftware/comms`. It lives here, not in `comms`,
    because `comms` must stay channel-free; see the root AGENTS.md.
  - `./socketmode` — `SocketModeClient` over a caller-supplied socket. No extra dependencies; kept
    off the root barrel so an HTTP-only app never loads it.

**Not a dependency: `koa`.** Your route parses the request and calls the dispatcher.

## API surface

### `.` — config and errors

| Export         | Kind                       | Shape                                                                                                                                                              | Notes                                                                                                                         |
| -------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `SlackConfig`  | interface + abstract class | `{ botToken, signingSecret?, appToken?, incomingWebhookUrl?, signatureMaxAgeSeconds?, requestTimeoutMs?, apiBaseUrl?, fetch?, retries?, rejectRateLimitedCalls? }` | Declaration-merged so one symbol is type and DI token. `retries` and `rejectRateLimitedCalls` go to `WebClient`; see Gotchas. |
| `SlackFetch`   | type                       | `@slack/web-api`'s `FetchFunction`                                                                                                                                 | The global `fetch` satisfies it.                                                                                              |
| `SlackError`   | class                      | `extends ServerkitError`                                                                                                                                           | —                                                                                                                             |
| `IsSlackError` | type guard                 | `(error: unknown) => error is SlackError`                                                                                                                          | —                                                                                                                             |

### `.` — signature verification

| Export                                    | Kind      | Shape                                                       | Notes                                      |
| ----------------------------------------- | --------- | ----------------------------------------------------------- | ------------------------------------------ |
| `verifySlackSignature`                    | function  | `(input: VerifySlackSignatureInput) => void`                | Pure. **Throws** `SlackError` on failure.  |
| `VerifySlackSignatureInput`               | type      | Raw body, headers, and `SlackSignatureOptions`              | —                                          |
| `SlackSignatureOptions`                   | type      | Signing secret plus max age                                 | —                                          |
| `SlackSignatureFailureReason`             | type      | Reason codes landing in `internalDetails.reason`            | —                                          |
| `SlackSignaturePolicy`                    | class     | `extends Policy<SlackSignaturePolicyContext>`               | Policy form — denies rather than throwing. |
| `SlackSignaturePolicyContext`             | interface | Structurally compatible with koa's `SignaturePolicyContext` | What lets `requireSignature` drive it.     |
| `SLACK_SIGNATURE_POLICY`                  | constant  | The `PolicyRegistryMap` key                                 | —                                          |
| `SLACK_SIGNATURE_HEADER`                  | constant  | `'X-Slack-Signature'`                                       | —                                          |
| `SLACK_REQUEST_TIMESTAMP_HEADER`          | constant  | `'X-Slack-Request-Timestamp'`                               | —                                          |
| `SLACK_SIGNATURE_DEFAULT_MAX_AGE_SECONDS` | constant  | Replay window                                               | —                                          |

### `.` — handlers and dispatch

| Export                       | Kind      | Shape                                                                                                                                                                                                                                          | Notes                                                           |
| ---------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `SlackEventHandler<TEvent>`  | interface | `handle(event, context: SlackEventContext)`                                                                                                                                                                                                    | —                                                               |
| `SlackEventHandlerMap`       | class     | `extends Map<string, SlackEventHandler>`                                                                                                                                                                                                       | Keyed by event type (`app_mention`, `message`).                 |
| `SlackCommandHandler`        | interface | `handle(payload: SlackCommandPayload)`                                                                                                                                                                                                         | —                                                               |
| `SlackCommandHandlerMap`     | class     | `extends Map<string, SlackCommandHandler>`                                                                                                                                                                                                     | Keyed by command name.                                          |
| `SlackInteractionHandler`    | interface | `handle(payload: SlackInteractionPayload)`                                                                                                                                                                                                     | —                                                               |
| `SlackInteractionHandlerMap` | class     | `extends Map<string, SlackInteractionHandler>`                                                                                                                                                                                                 | Keyed by `interactionRouteKey(payload)`.                        |
| `interactionRouteKey`        | function  | `(payload) => string \| undefined`                                                                                                                                                                                                             | `block_actions:<action_id>`, `view_submission:<callback_id>`, … |
| `SlackDispatcher`            | class     | `dispatchEvent(body, options?)`, `dispatchCommand(payload)`, `dispatchInteraction(payload)`                                                                                                                                                    | The entry point.                                                |
| `slackEventIdempotencyKey`   | function  | `(envelope: Pick<SlackEventCallback, 'event_id' \| 'team_id'>) => string`                                                                                                                                                                      | Team-scoped, so ids are unique across workspaces.               |
| Payload types                | —         | `SlackEventsRequest`, `SlackEventsResponse`, `SlackEventCallback`, `SlackEventContext`, `SlackCommandPayload`, `SlackCommandResponse`, `SlackInteractionPayload`, `SlackInteractionResponse`, `SlackInteractionType`, `IncomingWebhookPayload` | —                                                               |

`dispatchEvent(body, { idempotency })` wraps the handler in `IdempotencyStore.deduplicate` keyed by
`slackEventIdempotencyKey`. Slack redelivers events, so this is a real redelivery net, not just a
guard.

### `.` — client

| Export                             | Kind     | Shape                                                           | Notes                                                                   |
| ---------------------------------- | -------- | --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `SlackClient`                      | class    | `postMessage`, `postWebhook`, `openSocketModeUrl`, …            | Over `@slack/web-api`. Every call goes through `config.fetch` when set. |
| `adaptLogger`                      | function | Bridges `@maroonedsoftware/logger` to `@slack/web-api`'s logger | —                                                                       |
| `redactSlackUrl`                   | function | Strips the token from a webhook URL before logging              | Use it before logging any webhook URL.                                  |
| `SLACK_DEFAULT_REQUEST_TIMEOUT_MS` | constant | —                                                               | —                                                                       |

### `./comms`

| Export                     | Kind     | Shape                                                                   | Notes                                                                     |
| -------------------------- | -------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `createSlackNotifier`      | function | `(client: SlackClient, templates: TemplateRegistry) => Notifier`        | Recipient is a `response_url` (webhook) **or** a channel id.              |
| `dispatchSlackEvent`       | function | `(router, client, body) => Promise<{ challenge: string } \| undefined>` | Returns the `url_verification` challenge; routes `message`/`app_mention`. |
| `dispatchSlackCommand`     | function | `(router, client, payload) => Promise<void>`                            | Replies via `response_url` when present.                                  |
| `dispatchSlackInteraction` | function | `(router, client, payload) => Promise<void>`                            | **Only `block_actions`** is normalised.                                   |

### `./socketmode`

| Export                                   | Kind      | Shape                                                                                                                                                 | Notes                                                                         |
| ---------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `SocketModeClient`                       | class     | `new SocketModeClient({ openUrl, connect, handlers, logger, onError?, backoff?, connectTimeoutMs?, pingTimeoutMs? })`, `start()`, `stop()`, `isReady` | Acks every envelope before its handler runs.                                  |
| `SocketLike`                             | interface | `send(text)`, `close(code?, reason?)`, `onMessage(listener)`, `onClose(listener)`                                                                     | The whole transport contract. Discord's, plus an optional `onPing(listener)`. |
| `SocketConnect`                          | type      | `(url) => SocketLike \| Promise<SocketLike>`                                                                                                          | —                                                                             |
| `SocketModeHandlers`                     | type      | `{ onEventsApi?, onSlashCommand?, onInteractive? }`                                                                                                   | Each gets `(payload, SocketModeEnvelopeMeta)`.                                |
| `SocketModeEnvelopeMeta`                 | type      | `{ envelopeId, retryAttempt?, retryReason? }`                                                                                                         | —                                                                             |
| `SocketModeClientOptions`                | type      | —                                                                                                                                                     | —                                                                             |
| `SOCKET_MODE_DEFAULT_BACKOFF_INITIAL_MS` | constant  | `1_000`                                                                                                                                               | —                                                                             |
| `SOCKET_MODE_DEFAULT_CONNECT_TIMEOUT_MS` | constant  | `30_000`                                                                                                                                              | To open, then again for `hello`.                                              |
| `SOCKET_MODE_DEFAULT_PING_TIMEOUT_MS`    | constant  | `30_000`                                                                                                                                              | Needs `onPing` on the socket.                                                 |
| `SOCKET_MODE_DEFAULT_BACKOFF_MAX_MS`     | constant  | `30_000`                                                                                                                                              | —                                                                             |

## Canonical usage

```typescript
import {
  SlackConfig,
  SlackDispatcher,
  SlackEventHandlerMap,
  SlackSignaturePolicy,
  SLACK_SIGNATURE_POLICY,
  type SlackSignatureOptions,
} from '@maroonedsoftware/slack';

// Composition root
registry.register(SlackConfig).useValue(appConfig.getAs<SlackConfig>('slack'));
registry.register(MentionHandler).useClass(MentionHandler).asSingleton();

registry.register(SlackEventHandlerMap).useMap(SlackEventHandlerMap).set('app_mention', MentionHandler);
policies.set(SLACK_SIGNATURE_POLICY, SlackSignaturePolicy);

// Route — signature first, then dispatch
router.post('/slack/events', requireSignature<SlackSignatureOptions>('slack', { policy: SLACK_SIGNATURE_POLICY }), async ctx => {
  const body = JSON.parse(ctx.rawBody as string);
  ctx.body = await ctx.container.get(SlackDispatcher).dispatchEvent(body, { idempotency: ctx.container.get(IdempotencyStore) });
});
```

Channel-agnostic instead:

```typescript
import { dispatchSlackCommand, createSlackNotifier } from '@maroonedsoftware/slack/comms';

await dispatchSlackCommand(router, client, payload);
```

## Rules for generated code

- Verify the signature **before** parsing or dispatching, using `requireSignature` with
  `SLACK_SIGNATURE_POLICY`. The verification needs `ctx.rawBody`, so it must run before anything
  that re-serialises the body.
- Store `SlackConfig` in `AppConfig` and register the typed section. Never inline `signingSecret` or
  `botToken`.
- Pass an `IdempotencyStore` to `dispatchEvent`. Slack retries deliveries, so without it a flaky
  handler produces duplicate side effects.
- Scope idempotency keys by team — `slackEventIdempotencyKey` already does, and a raw `event_id` is
  not unique across workspaces.
- Handle the `url_verification` challenge. `dispatchSlackEvent` returns it; the native path expects
  you to echo it.
- Ack within 3 seconds and do slow work in a job. Slack times out and retries.
- Never log a webhook URL without `redactSlackUrl` — the token is in the path.
- Import `./comms` functions from `@maroonedsoftware/slack/comms`, never from the root.
- Import `SocketModeClient` from `@maroonedsoftware/slack/socketmode`. Pass
  `openUrl: () => slackClient.openSocketModeUrl()`; never cache a Socket Mode URL, since each is
  single-use.

## Gotchas

- **`WebClient` retries in the background by default**: ten retries over about thirty minutes, for a
  transport error, a non-200, or a rate limit it waited out. When a job queue or a host deadline
  already owns retrying, those retries outlive the caller and can deliver a stale message. Set
  `retries: 0`, and `rejectRateLimitedCalls: true` to reject with `WebAPIRateLimitedError` instead of
  pausing every call until `Retry-After` has passed.
- **`./comms` normalises only part of the surface.** `dispatchSlackInteraction` handles
  `block_actions` and returns silently for everything else; `view_submission` and `view_closed` stay
  on `SlackInteractionHandlerMap`. Mixing the two paths is expected, not a mistake.
- **The comms adapter sanitises broadcast sequences.** `<!everyone>`, `<!channel>`, `<!here>` (and
  their `<!channel|label>` forms) in outbound text are rewritten to literal `@everyone` / `@channel`
  / `@here` so user-supplied text cannot ping a workspace. The **native** `SlackClient` path does
  **not** do this — sanitise yourself there.
- **The recipient string is overloaded.** `createSlackNotifier` sends to a `response_url` when the
  string starts with `http`, and to a channel id otherwise. A channel id that somehow starts with
  `http` would be misrouted.
- **Bot messages are filtered out** of the comms path (`bot_id`, `subtype: 'bot_message'`) to avoid
  loops. The native event handlers see them.
- **Socket Mode acks are always empty.** The client acks before the handler runs, so a handler's
  return value is discarded; `view_submission` `response_action` errors cannot be sent that way.
  Reply through `response_url` or the Web API.
- **A Socket Mode socket should implement `onPing`.** Without it (the platform `WebSocket` cannot), a
  connection that dies without a close goes unnoticed for hours, until the lifetime Slack announced
  in `hello` runs out. With `ws`: `onPing: listener => ws.on('ping', () => listener())`.
- **`verifySlackSignature` throws; `SlackSignaturePolicy` denies.** Same logic, two shapes.
- **`signingSecret` is optional** because a Socket Mode app never verifies a request. Without it,
  verification fails closed with reason `missing_signing_secret`; it never checks against an empty key.
- **`openSocketModeUrl` uses `appToken`, not `botToken`.** Each URL it returns is single-use.
- **A transport failure in `postWebhook` has no `cause`.** The cause would quote the secret URL;
  the redacted reason is in `internalDetails.reason`.
- **The signature has a max-age replay window.** Clock skew on your host produces spurious
  verification failures.
- **`@slack/web-api` is a hard dependency**, unlike `comms` and `cache`. Installing this package
  pulls it in even if you only use the comms path.

## Working inside this package

```
src/
  index.ts                    Root barrel
  slack.config.ts             SlackConfig (interface + token)
  slack.error.ts              SlackError, IsSlackError
  slack.signature.ts          verifySlackSignature + header/constant exports
  slack.signature.policy.ts   SlackSignaturePolicy, SLACK_SIGNATURE_POLICY
  slack.event.handler.ts      Event handler + map, slackEventIdempotencyKey
  slack.command.handler.ts    Command handler + map
  slack.interaction.handler.ts Interaction handler + map, interactionRouteKey
  slack.dispatcher.ts         SlackDispatcher
  client/slack.client.ts      SlackClient
  client/slack.logger.adapter.ts adaptLogger, redactSlackUrl
  comms.ts                    Subpath entry — notifier, render, and the three dispatch functions
  slack.socket.ts             SocketLike, SocketConnect
  slack.socket.opener.ts      openSocket (internal: timeout and abort around connect)
  client/slack.socket.mode.client.ts SocketModeClient
  socketmode.ts               Subpath entry — SocketLike and SocketModeClient
```

Tests are in `tests/`, mirroring `src/`.

Invariants a change must not break:

- **Nothing reachable from `src/index.ts` may import `@maroonedsoftware/comms` or
  `@maroonedsoftware/cache`.** Both are optional peers; `cache` is imported `type`-only in the
  dispatcher for exactly this reason.
- No dependency on `@maroonedsoftware/koa`. `SlackSignaturePolicyContext` is structurally
  compatible with koa's context, which is what keeps the arrow out.
- Signature comparison stays constant-time, and the replay window stays enforced.
- The comms adapter's broadcast sanitisation is a security control, not formatting.
- The four chat packages (`slack`, `discord`, `telegram`, `whatsapp`) share a deliberate shape:
  config token, error + guard, verification function + policy, handler maps, dispatcher, client,
  `./comms` adapter. Keep a change consistent across all four.

User-visible changes need a changeset in `.changeset/`.
