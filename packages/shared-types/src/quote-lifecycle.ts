import { z } from 'zod';
import { QuoteLineInputSchema } from './quotes';

export const QuoteStatusEnum = z.enum(['DRAFT', 'SENT', 'ACCEPTED', 'EXPIRED', 'SUPERSEDED']);
export type QuoteStatus = z.infer<typeof QuoteStatusEnum>;

export const CreateQuoteDraftSchema = z.object({
  reservationId: z.string().uuid(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  lines: z.array(QuoteLineInputSchema).min(1),
  termsContent: z.string().min(10),
  depositCents: z.number().int().nonnegative().optional(),
  depositRatio: z.number().min(0).max(1).optional(),
  expiryHours: z.number().int().positive().optional()
}).strict();

export const SendQuoteSchema = z.object({
  expiryHours: z.number().int().positive().optional()
}).strict();

export const QuoteResponseSchema = z.object({
  id: z.string().uuid(),
  reservationId: z.string().uuid(),
  version: z.number().int().positive(),
  status: QuoteStatusEnum,
  currency: z.string().regex(/^[A-Z]{3}$/),
  lines: z.array(QuoteLineInputSchema.extend({ amountMinor: z.number().int().nonnegative() })),
  subtotalMinor: z.number().int().nonnegative(),
  depositRequiredMinor: z.number().int().nonnegative(),
  termsContent: z.string(),
  expiresAt: z.string().datetime().nullable(),
  acceptedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime()
}).strict();

export type CreateQuoteDraftInput = z.infer<typeof CreateQuoteDraftSchema>;
export type SendQuoteInput = z.infer<typeof SendQuoteSchema>;
export type QuoteResponse = z.infer<typeof QuoteResponseSchema>;
