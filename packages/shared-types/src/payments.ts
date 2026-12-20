import { z } from 'zod';

export const PaymentStatusEnum = z.enum([
  'PENDING',
  'SUCCEEDED',
  'FAILED',
  'PARTIALLY_REFUNDED',
  'REFUNDED'
]);
export type PaymentStatus = z.infer<typeof PaymentStatusEnum>;

export const CreateCheckoutSessionInputSchema = z.object({
  quoteId: z.string().uuid()
}).strict();

export const CheckoutSessionResponseSchema = z.object({
  paymentId: z.string().uuid(),
  reservationId: z.string().uuid(),
  quoteId: z.string().uuid(),
  provider: z.string().min(1),
  providerSessionId: z.string().min(1),
  checkoutUrl: z.string().url(),
  amountMinor: z.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  status: z.literal('PENDING'),
  reservationStatus: z.enum(['HELD', 'AWAITING_PAYMENT']),
  replayed: z.boolean()
}).strict();

export const PaymentDetailResponseSchema = z.object({
  paymentId: z.string().uuid(),
  reservationId: z.string().uuid(),
  quoteId: z.string().uuid().nullable(),
  provider: z.string().min(1),
  providerSessionId: z.string().min(1),
  amountMinor: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  status: PaymentStatusEnum,
  reservationStatus: z.enum([
    'HELD',
    'AWAITING_PAYMENT',
    'CONFIRMED',
    'CANCELED',
    'COMPLETED',
    'EXPIRED'
  ]),
  createdAt: z.string().datetime()
}).strict();

export type CreateCheckoutSessionInput = z.infer<typeof CreateCheckoutSessionInputSchema>;
export type CheckoutSessionResponse = z.infer<typeof CheckoutSessionResponseSchema>;
export type PaymentDetailResponse = z.infer<typeof PaymentDetailResponseSchema>;
