import { z } from 'zod';

// Prices are integer minor currency units. This contract is a subtotal
// calculation only; it is NOT an issued quote or a payable amount.
const SafeMinorUnitsSchema = z.number().int().nonnegative().refine(
  Number.isSafeInteger,
  'Amount must be a safe integer in minor currency units.'
);

export const QuoteLineInputSchema = z.object({
  code: z.string().min(1),
  description: z.string().min(1),
  quantity: z.number().int().positive().refine(Number.isSafeInteger),
  unitPriceMinor: SafeMinorUnitsSchema
}).strict();

export const QuoteSubtotalInputSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  lines: z.array(QuoteLineInputSchema).min(1)
}).strict().superRefine((value, ctx) => {
  const seen = new Set<string>();
  value.lines.forEach((line, index) => {
    if (seen.has(line.code)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Duplicate line code.',
        path: ['lines', index, 'code']
      });
    }
    seen.add(line.code);
  });
});

export const QuoteSubtotalResultSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  lines: z.array(QuoteLineInputSchema.extend({ amountMinor: SafeMinorUnitsSchema })),
  subtotalMinor: SafeMinorUnitsSchema
}).strict();

export type QuoteSubtotalInput = z.infer<typeof QuoteSubtotalInputSchema>;
export type QuoteSubtotalResult = z.infer<typeof QuoteSubtotalResultSchema>;
