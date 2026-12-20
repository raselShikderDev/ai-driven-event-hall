import { z } from 'zod';

export const FinancePaymentStatusSchema = z.enum([
  'PENDING', 'SUCCEEDED', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED'
]);

export const FinanceReservationStatusSchema = z.enum([
  'HELD', 'AWAITING_PAYMENT', 'CONFIRMED', 'CANCELED', 'COMPLETED', 'EXPIRED'
]);

export const FinancePaymentsQuerySchema = z.object({
  status: FinancePaymentStatusSchema.optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().uuid().optional()
}).strict();
export type FinancePaymentsQuery = z.infer<typeof FinancePaymentsQuerySchema>;

export const FinancePaymentSchema = z.object({
  id: z.string().uuid(),
  reservationId: z.string().uuid(),
  reservationReference: z.string().min(1),
  quoteId: z.string().uuid().nullable(),
  provider: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/),
  amountMinor: z.number().int().nonnegative(),
  paymentStatus: FinancePaymentStatusSchema,
  reservationStatus: FinanceReservationStatusSchema,
  createdAt: z.string().datetime()
}).strict();
export type FinancePayment = z.infer<typeof FinancePaymentSchema>;

export const FinancePaymentsResponseSchema = z.object({
  payments: z.array(FinancePaymentSchema),
  nextCursor: z.string().uuid().nullable()
}).strict();
export type FinancePaymentsResponse = z.infer<typeof FinancePaymentsResponseSchema>;
