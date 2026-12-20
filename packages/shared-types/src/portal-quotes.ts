import { z } from 'zod';
import { QuoteResponseSchema } from './quote-lifecycle';

export const AcceptQuoteInputSchema = z.object({
  expectedVersion: z.number().int().positive(),
  acceptTerms: z.literal(true, {
    errorMap: () => ({ message: 'You must explicitly review and accept the venue terms and conditions.' })
  })
}).strict();

export const AcceptQuoteResponseSchema = z.object({
  quote: QuoteResponseSchema,
  message: z.string()
}).strict();

export type AcceptQuoteInput = z.infer<typeof AcceptQuoteInputSchema>;
export type AcceptQuoteResponse = z.infer<typeof AcceptQuoteResponseSchema>;
