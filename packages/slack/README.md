# @maroonedsoftware/slack

Transport-agnostic Slack integration for ServerKit. The package gives you:

- a DI-friendly wrapper around `@slack/web-api` for sending messages and posting to incoming-webhook URLs, and
- a single `SlackDispatcher` service that routes parsed Slack payloads (Events API, slash commands, interactive components) to typed handlers.

The package owns no HTTP routes or signature middleware — wire `SlackDispatcher` from your own Koa, Express, Fastify, or Lambda handler.

## Installation

```bash
pnpm add @maroonedsoftware/slack
```

## Exports

| Symbol                               | Purpose                                                                                                                                                                                                                                                        |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SlackConfig`                        | Abstract `@Injectable()` token; carries `botToken`, optional `signingSecret`, `appToken`, `incomingWebhookUrl`, `signatureMaxAgeSeconds`, `requestTimeoutMs`, `apiBaseUrl`, `fetch`, `retries`, `rejectRateLimitedCalls`. Consumer registers a concrete value. |
| `SlackClient`                        | Wraps `@slack/web-api`'s `WebClient`; routes its diagnostics through ServerKit's `Logger`. Methods: `postMessage`, `updateMessage`, `deleteMessage`, `openView`, `postWebhook`, `openSocketModeUrl`. Underlying SDK reachable at `.web`.                       |
| `SlackDispatcher`                    | Three-method service: `dispatchEvent`, `dispatchCommand`, `dispatchInteraction`.                                                                                                                                                                               |
| `SlackEventHandlerMap`               | `Map<eventType, SlackEventHandler>` — register one handler per Slack event type (`app_mention`, `message`, …).                                                                                                                                                 |
| `SlackCommandHandlerMap`             | `Map<commandKeyword, SlackCommandHandler>` — register one handler per slash command (`/deploy`, …).                                                                                                                                                            |
| `SlackInteractionHandlerMap`         | `Map<routingKey, SlackInteractionHandler>` — keys are `${type}:${identifier}`; see [interaction routing](#interaction-routing).                                                                                                                                |
| `SlackError`                         | `ServerkitError` subclass for non-HTTP domain failures (signature mismatch, webhook POST failed, …).                                                                                                                                                           |
| `verifySlackSignature(input)`        | Pure helper that validates Slack's v0 HMAC scheme + replay window. No request/context coupling.                                                                                                                                                                |
| `SlackSignaturePolicy`               | `@maroonedsoftware/policies` form of `verifySlackSignature` (registered under `SLACK_SIGNATURE_POLICY`). Delegates to the helper but answers as a `PolicyResult`, so it slots into ServerKit's policy pipeline.                                                |
| `interactionRouteKey(payload)`       | Helper that produces the `SlackInteractionHandlerMap` key for a given payload.                                                                                                                                                                                 |
| `slackEventIdempotencyKey(envelope)` | Pure helper that derives a stable de-dup key (`slack:event:{team_id}:{event_id}`) for an `event_callback` envelope.                                                                                                                                            |

## Configuration

The package does not read `AppConfig` itself — services take `SlackConfig` directly via DI. Resolve it at bootstrap and register it:

```ts
import { AppConfigBuilder, AppConfigSourceJson } from '@maroonedsoftware/appconfig';
import { SlackConfig } from '@maroonedsoftware/slack';

const appConfig = await new AppConfigBuilder().addSource(new AppConfigSourceJson('./config.json')).build();

const slackConfig = appConfig.getAs<SlackConfig>('slack');
registry.register(SlackConfig).useValue(slackConfig);
```

```jsonc
// config.json
{
  "slack": {
    "botToken": "xoxb-...",
    "signingSecret": "...",
    "incomingWebhookUrl": "https://hooks.slack.com/services/...", // optional
    "signatureMaxAgeSeconds": 300, // optional
    "appToken": "xapp-...", // optional, Socket Mode only
    "apiBaseUrl": "https://slack.com/api/", // optional
  },
}
```

| Field                    | Required | Used by                                                                                                                                            |
| ------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `botToken`               | yes      | `SlackClient` constructor — passed to `WebClient`.                                                                                                 |
| `signingSecret`          | no       | Your signature verifier (Slack signs requests with this secret). Needed only when Slack calls you over HTTP; verification fails closed without it. |
| `appToken`               | no       | `SlackClient.openSocketModeUrl`: the `xapp-` token with `connections:write`.                                                                       |
| `apiBaseUrl`             | no       | Forwarded to `WebClient` as `slackApiUrl`.                                                                                                         |
| `requestTimeoutMs`       | no       | Timeout for `postWebhook` (default 10s).                                                                                                           |
| `fetch`                  | no       | The transport for every outbound call. See [bringing your own fetch](#bringing-your-own-fetch).                                                    |
| `retries`                | no       | Forwarded to `WebClient` as `retryConfig: { retries }`. Defaults to the SDK's ten retries over about thirty minutes; see below.                    |
| `rejectRateLimitedCalls` | no       | Forwarded to `WebClient`: reject a rate-limited call instead of pausing every call until `Retry-After` has passed.                                 |
| `incomingWebhookUrl`     | no       | `SlackClient.postWebhook` default URL when no per-call URL is supplied.                                                                            |
| `signatureMaxAgeSeconds` | no       | Replay-protection window for your signature verifier (default `300`).                                                                              |

## Sending messages

```ts
import { SlackClient } from '@maroonedsoftware/slack';

const slack = container.get(SlackClient);

// Bot-token Web API call
await slack.postMessage({ channel: '#ops', text: 'deploy complete :ship:' });

// Incoming webhook URL or a per-payload response_url follow-up
await slack.postWebhook({ text: 'still working on it…' }, payload.response_url);

// Anything not exposed as a typed passthrough — reach for the underlying client
await slack.web.users.info({ user: 'U123' });
```

`postWebhook` throws `SlackError` if neither `config.incomingWebhookUrl` nor an explicit URL is provided, if the HTTP response is non-2xx, or if the POST never reaches Slack. That last error carries the transport's reason with the URL's secret segment redacted, and no `cause`, because the cause would quote the URL.

### Bringing your own fetch

`SlackConfig.fetch` routes every outbound call through a transport the caller owns: an allowlisting host, a proxy, or a test. It covers the `WebClient` (as the SDK's own `fetch` option), `postWebhook`, and `openSocketModeUrl`. It defaults to the global `fetch`, and its type, `SlackFetch`, is the SDK's `FetchFunction`, so the global `fetch` satisfies it.

```ts
registry.register(SlackConfig).useValue({ ...appConfig.getAs<SlackConfig>('slack'), fetch: host.fetch });
```

### Owning retries

`WebClient` retries a failed call (a transport error, a non-200, a rate limit it waited out) ten times over about thirty minutes by default, in the background. When something else already owns retrying (a job queue, or a host that abandons a call at its own deadline), those retries carry on after the caller has given up and can deliver a message long after it stopped being true. Set `retries: 0`, and `rejectRateLimitedCalls: true` if a rate limit should fail the call rather than pause it:

```ts
registry.register(SlackConfig).useValue({ ...slackConfig, fetch: host.fetch, retries: 0, rejectRateLimitedCalls: true });
```

### The app token

Socket Mode authenticates with an app-level token (`xapp-...`, scope `connections:write`), not the bot token. `openSocketModeUrl()` trades it for a single-use WebSocket URL via `apps.connections.open`, over the same `fetch` and base URL. Call it again for every reconnect. It throws `SlackError` when `appToken` is not set, or when Slack does not hand back a URL.

## Receiving Slack requests

You own the route. The pattern is the same for all three Slack endpoint types:

1. Read the raw body (signature verification needs unparsed bytes).
2. Verify the Slack signature with `verifySlackSignature` (see [signature verification](#signature-verification)).
3. Parse the body for the endpoint type.
4. Call the matching `dispatcher.dispatch*` method.
5. If the dispatcher returns a value, send it as the response body; otherwise ack `200 ''`.

Examples below use Koa, but any HTTP framework works.

### Events API

```ts
import { SlackConfig, SlackDispatcher, SlackEventHandlerMap, verifySlackSignature, type SlackEventHandler } from '@maroonedsoftware/slack';
import rawBody from 'raw-body';

class AppMentionHandler implements SlackEventHandler {
  async handle(event: { type: 'app_mention'; channel: string; text: string }) {
    // Ack quickly — Slack retries any non-2xx within ~3s.
    // Offload slow work via @maroonedsoftware/jobbroker.
  }
}

// Bootstrap
registry.register(AppMentionHandler).useClass(AppMentionHandler).asSingleton();

registry.register(SlackEventHandlerMap).useMap(SlackEventHandlerMap).set('app_mention', AppMentionHandler);

// Route
router.post('/slack/events', async ctx => {
  const raw = await rawBody(ctx.req, { encoding: 'utf8' });
  verifySlackSignature({
    signingSecret: ctx.container.get(SlackConfig).signingSecret,
    rawBody: raw,
    timestamp: ctx.get('x-slack-request-timestamp'),
    signature: ctx.get('x-slack-signature'),
  });
  const result = await ctx.container.get(SlackDispatcher).dispatchEvent(JSON.parse(raw));
  if (result)
    ctx.body = result; // url_verification challenge
  else {
    ctx.status = 200;
    ctx.body = '';
  }
});
```

`dispatchEvent` returns `{ challenge }` for the `url_verification` handshake and `undefined` for everything else (event handlers run for their side effects). Unregistered event types are logged at debug and acked — Slack retries any non-2xx, so dropping unknown events on the floor is intentional.

#### Handling redelivery

Slack redelivers an `event_callback` (with an `X-Slack-Retry-Num` header) whenever your ack is slow or non-2xx, so an event can be handled more than once. Two ways to make delivery idempotent, most-durable first:

**Recommended — validate, enqueue, ack.** Do the minimum in the request (verify + parse), then enqueue a job keyed by `event_id` and ack `200` immediately. Deduplication is the queue's job: `@maroonedsoftware/jobbroker` maps to pg-boss's `singletonKey`, so enqueuing the same `event_id` twice collapses to one job that runs once, outside the request path.

```ts
// Inside the route, after verifying the signature and parsing the body:
const body = JSON.parse(raw);
if (body.type === 'url_verification') {
  ctx.body = { challenge: body.challenge };
  return;
}
if (body.type === 'event_callback') {
  await jobBroker.send('slack.event', body, { singletonKey: slackEventIdempotencyKey(body) });
}
ctx.status = 200;
ctx.body = ''; // ack fast; a worker calls dispatchEvent later
```

**Edge dedup — one store, one arg.** When you'd rather handle events inline, pass an `IdempotencyStore` and `dispatchEvent` runs the handler at most once per `event_id` (keyed by `slackEventIdempotencyKey`). A duplicate/dropped redelivery skips the handler and acks. Omit the option and behaviour is unchanged. The `url_verification` handshake is never de-duplicated.

```ts
import { IdempotencyStore } from '@maroonedsoftware/cache';

const result = await ctx.container.get(SlackDispatcher).dispatchEvent(JSON.parse(raw), {
  idempotency: ctx.container.get(IdempotencyStore),
});
```

### Slash commands

```ts
import {
  SlackCommandHandlerMap,
  SlackConfig,
  SlackDispatcher,
  verifySlackSignature,
  type SlackCommandHandler,
  type SlackCommandPayload,
} from '@maroonedsoftware/slack';
import rawBody from 'raw-body';

class DeployCommand implements SlackCommandHandler {
  async handle(payload: SlackCommandPayload) {
    return { response_type: 'in_channel' as const, text: `Deploying ${payload.text}…` };
  }
}

registry.register(DeployCommand).useClass(DeployCommand).asSingleton();

registry.register(SlackCommandHandlerMap).useMap(SlackCommandHandlerMap).set('/deploy', DeployCommand);

router.post('/slack/commands', async ctx => {
  const raw = await rawBody(ctx.req, { encoding: 'utf8' });
  verifySlackSignature({
    signingSecret: ctx.container.get(SlackConfig).signingSecret,
    rawBody: raw,
    timestamp: ctx.get('x-slack-request-timestamp'),
    signature: ctx.get('x-slack-signature'),
  });
  const form = new URLSearchParams(raw);
  const payload = {
    token: form.get('token') ?? '',
    team_id: form.get('team_id') ?? '',
    team_domain: form.get('team_domain') ?? '',
    channel_id: form.get('channel_id') ?? '',
    channel_name: form.get('channel_name') ?? '',
    user_id: form.get('user_id') ?? '',
    user_name: form.get('user_name') ?? '',
    command: form.get('command') ?? '',
    text: form.get('text') ?? '',
    response_url: form.get('response_url') ?? '',
    trigger_id: form.get('trigger_id') ?? '',
  } satisfies SlackCommandPayload;
  const result = await ctx.container.get(SlackDispatcher).dispatchCommand(payload);
  if (result) ctx.body = result;
  else {
    ctx.status = 200;
    ctx.body = '';
  }
});
```

If your handler returns a `SlackCommandResponse`, Slack renders it inline. Return `void` to ack with an empty 200 and follow up later via `slackClient.postWebhook(payload, payload.response_url)` (Slack accepts up to 30 minutes / 5 follow-ups per command).

### Interactive components

```ts
import {
  SlackConfig,
  SlackDispatcher,
  SlackInteractionHandlerMap,
  verifySlackSignature,
  type SlackInteractionHandler,
} from '@maroonedsoftware/slack';
import rawBody from 'raw-body';

registry.register(ApproveButton).useClass(ApproveButton).asSingleton();
registry.register(CreateTicketModal).useClass(CreateTicketModal).asSingleton();

registry
  .register(SlackInteractionHandlerMap)
  .useMap(SlackInteractionHandlerMap)
  .set('block_actions:approve', ApproveButton)
  .set('view_submission:create_ticket_modal', CreateTicketModal);

router.post('/slack/interactions', async ctx => {
  const raw = await rawBody(ctx.req, { encoding: 'utf8' });
  verifySlackSignature({
    signingSecret: ctx.container.get(SlackConfig).signingSecret,
    rawBody: raw,
    timestamp: ctx.get('x-slack-request-timestamp'),
    signature: ctx.get('x-slack-signature'),
  });
  const payload = JSON.parse(new URLSearchParams(raw).get('payload') ?? '{}');
  const result = await ctx.container.get(SlackDispatcher).dispatchInteraction(payload);
  if (result) ctx.body = result;
  else {
    ctx.status = 200;
    ctx.body = '';
  }
});
```

Slack POSTs interactive payloads as `application/x-www-form-urlencoded` with a single `payload` field whose value is JSON — that's why the snippet above unwraps `payload` after URL-decoding the form.

#### Interaction routing

`SlackInteractionHandlerMap` is keyed by `${type}:${identifier}`:

| Payload type      | Key                                    |
| ----------------- | -------------------------------------- |
| `block_actions`   | `block_actions:<actions[0].action_id>` |
| `view_submission` | `view_submission:<view.callback_id>`   |
| `view_closed`     | `view_closed:<view.callback_id>`       |
| `shortcut`        | `shortcut:<callback_id>`               |
| `message_action`  | `message_action:<callback_id>`         |

`interactionRouteKey(payload)` is exported in case you want to compute the key yourself (e.g. to register handlers dynamically). View-submission handlers may return a `SlackInteractionResponse` with `response_action: 'errors' | 'update' | 'push' | 'clear'` to drive Slack's modal flow.

## Signature verification

`verifySlackSignature` is a pure function — no request, context, or framework awareness. The caller pulls headers and the raw body from whatever transport it's using and passes them in:

```ts
import { verifySlackSignature, SlackError } from '@maroonedsoftware/slack';

try {
  verifySlackSignature({
    signingSecret: slackConfig.signingSecret,
    rawBody, // exactly what Slack sent
    timestamp: req.headers['x-slack-request-timestamp'] as string,
    signature: req.headers['x-slack-signature'] as string,
    maxAgeSeconds: slackConfig.signatureMaxAgeSeconds, // optional, default 300
  });
} catch (err) {
  if (err instanceof SlackError) {
    // err.internalDetails.reason is one of:
    //   'missing_timestamp' | 'invalid_timestamp' | 'stale_timestamp'
    //   'missing_signature' | 'invalid_signature'
    throw httpError(401).withCause(err);
  }
  throw err;
}
```

What the helper enforces:

1. A signing secret is configured. Without one the helper throws with reason `missing_signing_secret`, so an HTTP route on a Socket Mode config fails closed.
1. `X-Slack-Request-Timestamp` is present and an integer.
1. `|now - timestamp| <= maxAgeSeconds` (default 300) — replay protection.
1. `X-Slack-Signature` matches `v0=` + `HMAC-SHA256(signingSecret, "v0:{timestamp}:{rawBody}")` as hex, compared with `crypto.timingSafeEqual`.

On any failure the helper throws `SlackError` with `internalDetails.reason` set to a `SlackSignatureFailureReason` code. Map to HTTP 401 at the route boundary.

For deterministic tests, pass `now` (Unix seconds) to override the clock.

### As a policy

`SlackSignaturePolicy` is the same rule wrapped as a `@maroonedsoftware/policies` policy, so signature verification slots into ServerKit's policy pipeline alongside session/MFA policies. It delegates to `verifySlackSignature` (one source of truth) but returns a `PolicyResult` instead of throwing — denying with the same `SlackSignatureFailureReason` as the denial `reason`, and anchoring the replay window to the evaluation's `envelope.now`.

Register it in your `PolicyRegistryMap` and evaluate it via `PolicyService`:

```ts
import { SlackSignaturePolicy, SLACK_SIGNATURE_POLICY, SlackConfig } from '@maroonedsoftware/slack';

// wiring
registry.set(SLACK_SIGNATURE_POLICY, SlackSignaturePolicy);

// in a route handler (ctx is a ServerKit Koa context)
const result = await ctx.container.get(PolicyService).check(SLACK_SIGNATURE_POLICY, {
  rawBody: ctx.rawBody,
  getHeader: name => ctx.get(name),
  options: ctx.container.get(SlackConfig),
});
if (isPolicyResultDenied(result)) throw httpError(401).withInternalDetails(result.internalDetails ?? {});
```

The context (`rawBody` + a case-insensitive `getHeader` + `options`) is structurally compatible with `@maroonedsoftware/koa`'s `SignaturePolicyContext<SlackSignatureOptions>`, so the koa `requireSignature` middleware can drive this policy when it's registered under the signature policy name — no koa dependency in this package.

## Socket Mode

`@maroonedsoftware/slack/socketmode` receives events, slash commands, and interactive payloads over a Slack Socket Mode WebSocket, for an app with no public HTTP endpoint. The caller supplies the socket, so the package never opens a connection of its own.

```ts
import { SlackClient } from '@maroonedsoftware/slack';
import { SocketModeClient } from '@maroonedsoftware/slack/socketmode';

const slack = container.get(SlackClient); // SlackConfig.appToken must be set

const socketMode = new SocketModeClient({
  openUrl: () => slack.openSocketModeUrl(),
  connect: url => host.socket(url), // anything satisfying SocketLike
  handlers: {
    onEventsApi: (event, { envelopeId }) => dispatcher.dispatchEvent(event),
    onSlashCommand: payload => slack.postWebhook({ text: 'on it' }, payload.response_url),
    onInteractive: payload => dispatcher.dispatchInteraction(payload),
  },
  logger,
  onError: error => logger.error('Socket Mode stopped', error),
});

await socketMode.start();
// on shutdown
socketMode.stop();
```

`SocketLike` is the whole transport contract: `send(text)`, `close(code?, reason?)`, `onMessage(listener)`, and `onClose(listener)`, plus an optional `onPing(listener)`. `connect` may answer with the socket or a promise of one.

How it behaves:

- **Every envelope is acked the moment it arrives**, before its handler runs, so a slow handler never misses Slack's 3-second window. The ack is always empty, so a handler cannot answer through it: reply with the payload's `response_url` or the Web API. That rules out `view_submission` `response_action` errors, which only travel in an ack.
- Handlers get the payload plus `{ envelopeId, retryAttempt?, retryReason? }`. A handler that throws or rejects is logged, and the client carries on.
- `hello` sets `isReady`.
- `disconnect` with `refresh_requested` or `warning` opens a fresh URL and moves to it before closing the old socket. `link_disabled` stops the client and calls `onError`.
- Any other close reconnects with backoff: 1s doubling to 30s (configurable through `backoff`), reset by the next `hello`.
- A connection that does not open within `connectTimeoutMs` (30s), or then does not say `hello` within the same time, is dropped and retried.
- **Implement `onPing` if your transport exposes ping frames.** Slack pings every few seconds, and on a quiet connection nothing else shows it is alive. From the first ping on, a connection that goes `pingTimeoutMs` (30s) without a ping or a frame is replaced. With the `ws` package that is `onPing: listener => ws.on('ping', () => listener())`. The platform `WebSocket` hides pings: there, a connection that dies without a close is only replaced once it outlives the lifetime Slack announced in `hello`, which is hours.
- `start()` rejects if the first URL or socket cannot be opened. Later reconnects retry instead.
- `stop()` closes the socket and cancels any attempt in flight or pending. The client does not reconnect until you call `start()` again.

## Use with `@maroonedsoftware/comms`

The `@maroonedsoftware/slack/comms` subpath adapts this package to the channel-agnostic
[`@maroonedsoftware/comms`](../comms) router, so a `command` / `action` / `message` handler written
once runs on Slack and every other wired channel. It declares `@maroonedsoftware/comms` as an
**optional peer** — the slack core doesn't depend on it.

```ts
import { SlackClient, SlackConfig, verifySlackSignature } from '@maroonedsoftware/slack';
import { dispatchSlackCommand, dispatchSlackInteraction, dispatchSlackEvent, createSlackNotifier } from '@maroonedsoftware/slack/comms';
import { router } from './router.js'; // a shared ChannelRouter

router.post('/slack/commands', async ctx => {
  const raw = await rawBody(ctx.req, { encoding: 'utf8' });
  verifySlackSignature({
    signingSecret: ctx.container.get(SlackConfig).signingSecret,
    rawBody: raw,
    timestamp: ctx.get('x-slack-request-timestamp'),
    signature: ctx.get('x-slack-signature'),
  });
  await dispatchSlackCommand(router, ctx.container.get(SlackClient), Object.fromEntries(new URLSearchParams(raw)) as never);
  ctx.status = 200;
  ctx.body = '';
});
```

- `dispatchSlackEvent` (→ `message`/`app_mention`, replies via `chat.postMessage`; also returns the
  `url_verification` challenge), `dispatchSlackCommand` (→ `command`, replies via `response_url`),
  `dispatchSlackInteraction` (→ `action` for `block_actions`). `view_submission`/modals stay on the
  native `SlackInteractionHandlerMap`.
- `createSlackNotifier(client, router.templates)` sends proactively. Buttons render as a Block Kit
  `actions` block; `reply.sendTemplate(name, data)` renders a registered Slack template;
  `reply.sendNative(payload)` posts raw Block Kit.

## Limitations

- v1 supports a single workspace via the bot token in `SlackConfig`. Multi-workspace OAuth install is out of scope.
- Socket Mode acks are always empty (see [Socket Mode](#socket-mode)).

## License

MIT — see [LICENSE](./LICENSE).
