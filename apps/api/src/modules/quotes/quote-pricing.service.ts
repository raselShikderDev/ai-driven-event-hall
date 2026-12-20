import {
  QuoteSubtotalInputSchema,
  QuoteSubtotalResultSchema,
  type QuoteSubtotalResult
} from '@eventhall/shared-types';

const MAX_SAFE_MINOR_UNITS = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Computes an itemized subtotal without trusting a client-supplied total.
 * Staff-supplied unit prices still require authorization and versioned
 * persistence before they can become a customer-facing quote.
 * Tax, discounts, deposits, and payable totals are intentionally excluded.
 */
export function calculateQuoteSubtotal(input: unknown): QuoteSubtotalResult {
  const parsed = QuoteSubtotalInputSchema.parse(input);
  let subtotal = 0n;
  const lines = parsed.lines.map((line) => {
    const amount = BigInt(line.quantity) * BigInt(line.unitPriceMinor);
    if (amount > MAX_SAFE_MINOR_UNITS) {
      throw new RangeError('Line amount exceeds the safe minor-unit limit.');
    }
    subtotal += amount;
    if (subtotal > MAX_SAFE_MINOR_UNITS) {
      throw new RangeError('Subtotal exceeds the safe minor-unit limit.');
    }
    return { ...line, amountMinor: Number(amount) };
  });
  return QuoteSubtotalResultSchema.parse({
    currency: parsed.currency,
    lines,
    subtotalMinor: Number(subtotal)
  });
}
