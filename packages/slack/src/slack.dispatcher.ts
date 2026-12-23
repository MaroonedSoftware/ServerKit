import { Injectable } from 'injectkit';
import { Logger } from '@maroonedsoftware/logger';
import type { IdempotencyStore } from '@maroonedsoftware/cache';
import { slackEventIdempotencyKey } from './slack.event.handler.js';
import type { SlackEventCallback, SlackEventHandler } from './slack.event.handler.js';
import type { SlackCommandHandler, SlackCommandPayload, SlackCommandResponse } from './slack.command.handler.js';
import {
  interactionRouteKey,
  SlackInteractionHandler,
  type SlackInteractionPayload,
  type SlackInteractionResponse,
} from './slack.interaction.handler.js';

/**
 * Body shape Slack POSTs to the Events API endpoint. The handshake variant
 * (`url_verification`) is sent once during app configuration; the rest of the
 * traffic is `event_callback` envelopes (or other future top-level types).
 */
export type SlackEventsRequest =
  { type: 'url_verification'; challenge: string; token?: string } | SlackEventCallback | { type: string; [key: string]: unknown };

/**
 * Response Slack expects for the `url_verification` handshake. For
 * `event_callback` and unknown event types, the dispatcher returns
 * `undefined` and the caller should ack with HTTP 200.
 */
export type SlackEventsResponse = { challenge: string } | undefined;

/**
 * Injectable map of command keyword (e.g. `/deploy`) → {@link SlackCommandHandler}.
 *
 * @example
 * ```ts
 * registry.register(DeployCommandHandler).useClass(DeployCommandHandler).asSingleton();
 *
 * registry
 *   .register(SlackCommandHandlerMap)
 *   .useMap(SlackCommandHandlerMap)
 *   .set('/deploy', DeployCommandHandler);
 * ```
 */
@Injectable()
export class SlackCommandHandlerMap extends Map<string, SlackCommandHandler> {}

/**
 * Injectable map of Slack event type → {@link SlackEventHandler}. Consumers
 * register handlers at bootstrap and place an instance of this map in their
 * DI container; {@link SlackDispatcher.dispatchEvent} resolves it per request.
 *
 * @example
 * ```ts
 * registry.register(MyAppMentionHandler).useClass(MyAppMentionHandler).asSingleton();
 *
 * registry
 *   .register(SlackEventHandlerMap)
 *   .useMap(SlackEventHandlerMap)
 *   .set('app_mention', MyAppMentionHandler);
 * ```
 */
@Injectable()
export class SlackEventHandlerMap extends Map<string, SlackEventHandler> {}

/**
 * Injectable map of interaction routing keys → {@link SlackInteractionHandler}.
 *
 * Keys are produced by `interactionRouteKey(payload)`, which combines the
 * payload `type` with the relevant identifier (`action_id`, `callback_id`,
 * etc.). Register handlers under the same key shape:
 *
 * @example
 * ```ts
 * registry.register(ApproveHandler).useClass(ApproveHandler).asSingleton();
 * registry.register(CreateTicketHandler).useClass(CreateTicketHandler).asSingleton();
 *
 * registry
 *   .register(SlackInteractionHandlerMap)
 *   .useMap(SlackInteractionHandlerMap)
 *   .set('block_actions:approve_button', ApproveHandler)
 *   .set('view_submission:create_ticket_modal', CreateTicketHandler);
 * ```
 */
@Injectable()
export class SlackInteractionHandlerMap extends Map<string, SlackInteractionHandler> {}

/**
 * Single entry point for dispatching parsed Slack payloads to registered
 * handlers. Transport-agnostic: the consumer is responsible for receiving
 * the HTTP request, verifying the signature, parsing the body, calling the
 * appropriate `dispatch*` method, and serializing the response.
 *
 * @example Koa route
 * ```ts
 * router.post('/slack/events', async (ctx) => {
 *   const raw = await rawBody(ctx.req, { encoding: 'utf8' });
 *   verifySlackSignature({
 *     signingSecret: ctx.container.get(SlackConfig).signingSecret,
 *     rawBody: raw,
 *     timestamp: ctx.get('x-slack-request-timestamp'),
 *     signature: ctx.get('x-slack-signature'),
 *   });
 *   const result = await ctx.container.get(SlackDispatcher).dispatchEvent(JSON.parse(raw));
 *   if (result) ctx.body = result;
 *   else { ctx.status = 200; ctx.body = ''; }
 * });
 * ```
 */
@Injectable()
export class SlackDispatcher {
  constructor(
    private readonly events: SlackEventHandlerMap,
    private readonly commands: SlackCommandHandlerMap,
    private readonly interactions: SlackInteractionHandlerMap,
    private readonly logger: Logger,
  ) {}

  /**
   * Dispatch a parsed Events API body.
   *
   * - Returns `{ challenge }` for `url_verification` — the caller serializes
   *   it as the response body. This handshake is NEVER de-duplicated: it must
   *   always echo the challenge.
   * - For `event_callback`, looks up a handler in {@link SlackEventHandlerMap}
   *   keyed by `event.type` and invokes it. Returns `undefined`. Slack retries
   *   any non-2xx so unknown event types are logged at debug and acked.
   * - For any other top-level type, logs and returns `undefined`.
   *
   * Pass `options.idempotency` to de-duplicate `event_callback` deliveries: Slack
   * redelivers events (with an `X-Slack-Retry-Num` header) on a slow/failed ack,
   * so wrapping the handler in an {@link IdempotencyStore} keyed by
   * {@link slackEventIdempotencyKey} runs it at most once per `event_id`. A
   * `duplicate`/`dropped` outcome skips the handler and acks (returns `undefined`).
   * When `options.idempotency` is omitted, behaviour is unchanged.
   */
  async dispatchEvent(body: SlackEventsRequest, options?: { idempotency?: IdempotencyStore }): Promise<SlackEventsResponse> {
    if (body.type === 'url_verification') {
      return { challenge: (body as { challenge: string }).challenge };
    }

    if (body.type === 'event_callback') {
      const envelope = body as SlackEventCallback;
      const handleEvent = async (): Promise<void> => {
        const handler = this.events.get(envelope.event.type);
        if (handler) {
          await handler.handle(envelope.event, {
            teamId: envelope.team_id,
            eventId: envelope.event_id,
            eventTime: envelope.event_time,
            envelope,
          });
        } else {
          this.logger.debug('No Slack event handler registered for event type', { type: envelope.event.type });
        }
      };

      if (options?.idempotency) {
        const key = slackEventIdempotencyKey(envelope);
        const outcome = await options.idempotency.deduplicate(key, handleEvent);
        if (outcome.status === 'dropped') {
          this.logger.warn('Slack event dead-lettered after repeated failures', { key, attempts: outcome.attempts });
        }
        if (outcome.status === 'processed' && outcome.recordError) {
          this.logger.warn('Slack event was handled, but could not be recorded as handled', { key, error: outcome.recordError });
        }
        return undefined;
      }

      await handleEvent();
      return undefined;
    }

    this.logger.debug('Unhandled Slack events payload type', { type: body.type });
    return undefined;
  }

  /**
   * Dispatch a parsed slash-command payload.
   *
   * Looks up a handler in {@link SlackCommandHandlerMap} keyed by
   * `payload.command` (e.g. `/deploy`). If the handler returns a response,
   * the caller serializes it as JSON; otherwise the caller acks with `200 ''`
   * and the handler is expected to follow up via `payload.response_url`.
   */
  async dispatchCommand(payload: SlackCommandPayload): Promise<SlackCommandResponse | void> {
    const handler = this.commands.get(payload.command);
    if (!handler) {
      this.logger.debug('No Slack command handler registered', { command: payload.command });
      return undefined;
    }
    return await handler.handle(payload);
  }

  /**
   * Dispatch a parsed interactive payload (block actions, view submission,
   * shortcut, etc.). Computes a routing key via {@link interactionRouteKey}
   * and looks it up in {@link SlackInteractionHandlerMap}.
   */
  async dispatchInteraction(payload: SlackInteractionPayload): Promise<SlackInteractionResponse | void> {
    const key = interactionRouteKey(payload);
    if (!key) {
      this.logger.debug('Slack interaction payload missing routable identifier', { type: payload.type });
      return undefined;
    }
    const handler = this.interactions.get(key);
    if (!handler) {
      this.logger.debug('No Slack interaction handler registered', { key });
      return undefined;
    }
    return await handler.handle(payload);
  }
}
