import type { QuoteResponse } from '@eventhall/shared-types';

export function describeQuoteState(quote: QuoteResponse, now: number = Date.now()): string {
  if (quote.status === 'SENT') {
    if (quote.expiresAt === null) return 'Expiry has not been set. Contact venue staff before making a decision.';
    if (Date.parse(quote.expiresAt) <= now) return 'This quote has expired. Ask staff for a new quote.';
    return 'This quote is awaiting your decision. Viewing it does not reserve the date.';
  }
  if (quote.status === 'ACCEPTED') return 'Terms accepted. Your reservation is not confirmed by this status alone.';
  if (quote.status === 'SUPERSEDED') return 'A newer version replaces this quote. Ask staff for the current version.';
  if (quote.status === 'EXPIRED') return 'This quote has expired. Ask staff for a new quote.';
  return 'Draft quote. Staff has not sent this version for acceptance.';
}

export function formatMinorAmount(minor: number, currency: string): string {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(minor / Math.pow(10, digits));
}

export function formatUtc(value: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'UTC'
  }).format(new Date(value)) + ' UTC';
}
