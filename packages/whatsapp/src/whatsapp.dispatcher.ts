import { Injectable } from 'injectkit';
import { Logger } from '@maroonedsoftware/logger';
import type { IdempotencyStore } from '@maroonedsoftware/cache';
import {
  interactiveReplyId,
  whatsappMessageIdempotencyKey,
  whatsappStatusIdempotencyKey,
  WhatsAppInteractiveHandler,
  WhatsAppMessageHandler,
  WhatsAppStatusHandler,
  type WhatsAppMessage,
  type WhatsAppMessageContext,
  type WhatsAppStatus,
  type WhatsAppValue,
  type WhatsAppWebhookBody,
} from './whatsapp.message.handler.js';

/**
 * Per-call options for {@link WhatsAppDispatcher.dispatchWebhook}.
 *
 * Pass `idempotency` to de-duplicate at-least-once redeliveries: WhatsApp resends
 * the entire webhook on any non-2xx ack, so each message and status is wrapped in
 * an {@link IdempotencyStore} and processed at most once per item. Omit it for the
 * default at-least-once behaviour.
 */
export type WhatsAppDispatchOptions = { idempotency?: IdempotencyStore };

/**
 * Injectable map of WhatsApp message `type` → {@link WhatsAppMessageHandler}.
 *
 * @example
 * ```ts
 * registry.register(TextMessageHandler).useClass(TextMessageHandler).asSingleton();
 *
 * registry
 *   .register(WhatsAppMessageHandlerMap)
 *   .useMap(WhatsAppMessageHandlerMap)
 *   .set('text', TextMessageHandler);
 * ```
 */
@Injectable()
export class WhatsAppMessageHandlerMap extends Map<string, WhatsAppMessageHandler> {}

/**
 * Injectable map of interactive reply id → {@link WhatsAppInteractiveHandler}.
 * Keys are the developer-defined ids produced by `interactiveReplyId(message)`.
 *
 * @example
 * ```ts
 * registry.register(ConfirmOrderHandler).useClass(ConfirmOrderHandler).asSingleton();
 *
 * registry
 *   .register(WhatsAppInteractiveHandlerMap)
 *   .useMap(WhatsAppInteractiveHandlerMap)
 *   .set('confirm_order', ConfirmOrderHandler);
 * ```
 */
@Injectable()
export class WhatsAppInteractiveHandlerMap extends Map<string, WhatsAppInteractiveHandler> {}

/**
 * Injectable map of delivery status value (`sent`/`delivered`/`read`/`failed`) →
 * {@link WhatsAppStatusHandler}.
 */
@Injectable()
export class WhatsAppStatusHandlerMap extends Map<string, WhatsAppStatusHandler> {}

/**
 * Single entry point for dispatching parsed WhatsApp Cloud API webhook bodies to
 * registered handlers. Transport-agnostic: the consumer receives the HTTP
 * request, verifies the signature, parses the JSON body, calls
 * {@link WhatsAppDispatcher.dispatchWebhook}, and acks `200`.
 *
 * A webhook body is a batch — the dispatcher walks every entry → change → value,
 * dispatching each message and status. WhatsApp retries any non-2xx, so handlers
 * should ack quickly and offload slow work.
 *
 * @example Koa route (POST — message delivery)
 * ```ts
 * router.post('/whatsapp/webhook', async (ctx) => {
 *   const raw = await rawBody(ctx.req, { encoding: 'utf8' });
 *   verifyWhatsAppSignature({
 *     appSecret: ctx.container.get(WhatsAppConfig).appSecret,
 *     rawBody: raw,
 *     signature: ctx.get('x-hub-signature-256'),
 *   });
 *   await ctx.container.get(WhatsAppDispatcher).dispatchWebhook(JSON.parse(raw));
 *   ctx.status = 200;
 * });
 * ```
 */
@Injectable()
export class WhatsAppDispatcher {
  constructor(
    private readonly messages: WhatsAppMessageHandlerMap,
    private readonly interactives: WhatsAppInteractiveHandlerMap,
    private readonly statuses: WhatsAppStatusHandlerMap,
    private readonly logger: Logger,
  ) {}

  /**
   * Walks the batched webhook body, dispatching every message and status it
   * contains. Resolves once all handlers have settled.
   *
   * Pass `options.idempotency` to de-duplicate at-least-once redeliveries. Because
   * WhatsApp resends the whole webhook (not the failed item) on a non-2xx ack,
   * de-duplication is PER ITEM: each message is keyed by
   * {@link whatsappMessageIdempotencyKey} and each status by
   * {@link whatsappStatusIdempotencyKey}, so a redelivered batch replays only the
   * items it has not already processed. A `duplicate`/`dropped` outcome skips that
   * item and moves on. When `options.idempotency` is omitted, behaviour is unchanged.
   */
  async dispatchWebhook(body: WhatsAppWebhookBody, options?: WhatsAppDispatchOptions): Promise<void> {
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (!value) continue;
        for (const message of value.messages ?? []) {
          await this.dispatchMessage(message, entry.id, value, options);
        }
        for (const status of value.statuses ?? []) {
          await this.dispatchStatus(status, entry.id, value, options);
        }
      }
    }
  }

  /**
   * Dispatch a single message. Interactive and quick-reply-button messages are
   * routed by their developer-defined id ({@link WhatsAppInteractiveHandlerMap})
   * first; everything else (and id-less interactives with no specific handler)
   * falls back to the message-type map ({@link WhatsAppMessageHandlerMap}).
   */
  private async dispatchMessage(message: WhatsAppMessage, wabaId: string, value: WhatsAppValue, options?: WhatsAppDispatchOptions): Promise<void> {
    const work = async (): Promise<void> => {
      const context: WhatsAppMessageContext = {
        phoneNumberId: value.metadata.phone_number_id,
        displayPhoneNumber: value.metadata.display_phone_number,
        wabaId,
        contact: value.contacts?.find(c => c.wa_id === message.from) ?? value.contacts?.[0],
        value,
      };

      const replyId = interactiveReplyId(message);
      if (replyId) {
        const interactive = this.interactives.get(replyId);
        if (interactive) {
          await interactive.handle(message, context);
          return;
        }
      }

      const handler = this.messages.get(message.type);
      if (!handler) {
        this.logger.debug('No WhatsApp message handler registered', { type: message.type, replyId });
        return;
      }
      await handler.handle(message, context);
    };

    if (options?.idempotency) {
      const key = whatsappMessageIdempotencyKey(message);
      const outcome = await options.idempotency.deduplicate(key, work);
      if (outcome.status === 'dropped') {
        this.logger.warn('WhatsApp message dead-lettered after repeated failures', { key, attempts: outcome.attempts });
      }
      if (outcome.status === 'processed' && outcome.recordError) {
        this.logger.warn('WhatsApp message was handled, but could not be recorded as handled', { key, error: outcome.recordError });
      }
      return;
    }

    await work();
  }

  /** Dispatch a single delivery status, keyed by `status.status`. */
  private async dispatchStatus(status: WhatsAppStatus, wabaId: string, value: WhatsAppValue, options?: WhatsAppDispatchOptions): Promise<void> {
    const work = async (): Promise<void> => {
      const handler = this.statuses.get(status.status);
      if (!handler) {
        this.logger.debug('No WhatsApp status handler registered', { status: status.status });
        return;
      }
      await handler.handle(status, {
        phoneNumberId: value.metadata.phone_number_id,
        displayPhoneNumber: value.metadata.display_phone_number,
        wabaId,
        value,
      });
    };

    if (options?.idempotency) {
      const key = whatsappStatusIdempotencyKey(status);
      const outcome = await options.idempotency.deduplicate(key, work);
      if (outcome.status === 'dropped') {
        this.logger.warn('WhatsApp status dead-lettered after repeated failures', { key, attempts: outcome.attempts });
      }
      if (outcome.status === 'processed' && outcome.recordError) {
        this.logger.warn('WhatsApp status was handled, but could not be recorded as handled', { key, error: outcome.recordError });
      }
      return;
    }

    await work();
  }
}
