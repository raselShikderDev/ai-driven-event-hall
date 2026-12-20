import { z } from 'zod';

export const StripeWebhookPayloadSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  data: z.object({
    object: z.record(z.unknown())
  })
}).passthrough();

export const WebhookProcessingResultSchema = z.object({
  received: z.literal(true),
  eventId: z.string(),
  eventType: z.string(),
  action: z.enum(['CONFIRMED', 'PAYMENT_EXCEPTION_UNCONFIRMED', 'IGNORED', 'DUPLICATE', 'PAYMENT_FAILED']),
  reservationId: z.string().uuid().nullable().optional()
}).strict();

export type StripeWebhookPayload = z.infer<typeof StripeWebhookPayloadSchema>;
export type WebhookProcessingResult = z.infer<typeof WebhookProcessingResultSchema>;
