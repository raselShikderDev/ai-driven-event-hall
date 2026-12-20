import crypto from 'node:crypto';
import {
  AcceptQuoteInputSchema,
  CreateQuoteDraftSchema,
  SendQuoteSchema,
  QuoteResponseSchema,
  type CreateQuoteDraftInput,
  type SendQuoteInput,
  type QuoteResponse,
  type QuoteStatus
} from '@eventhall/shared-types';
import { calculateQuoteSubtotal } from './quote-pricing.service';

export interface QuoteRecord {
  id: string;
  reservationId: string;
  version: number;
  status: QuoteStatus;
  currency: string;
  lines: Array<{ code: string; description: string; quantity: number; unitPriceMinor: number; amountMinor: number }>;
  subtotalMinor: number;
  depositRequiredMinor: number;
  termsContent: string;
  expiresAt: Date | null;
  acceptedAt: Date | null;
  createdAt: Date;
}

export interface QuotesRepository {
  findLatestByReservation(reservationId: string): Promise<QuoteRecord | null>;
  findById(id: string): Promise<QuoteRecord | null>;
  createDraft(record: Omit<QuoteRecord, "id" | "createdAt">): Promise<QuoteRecord>;
  supersedeOlderDrafts(reservationId: string, currentId: string): Promise<void>;
  updateStatus(id: string, status: QuoteStatus, expiresAt?: Date): Promise<QuoteRecord>;
}

function resolveDepositRequired(
  subtotalMinor: number,
  explicitDeposit?: number,
  explicitRatio?: number
): number {
  if (explicitDeposit !== undefined) {
    if (explicitDeposit > subtotalMinor) {
      throw new Error('Deposit cannot exceed total quote subtotal.');
    }
    return explicitDeposit;
  }
  if (explicitRatio !== undefined) {
    return Math.round(subtotalMinor * explicitRatio);
  }
  const envRatio = process.env.VENUE_DEPOSIT_RATIO;
  if (envRatio && envRatio.trim() !== '') {
    const ratio = Number(envRatio.trim());
    if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 1) {
      return Math.round(subtotalMinor * ratio);
    }
  }
  return 0;
}

function resolveExpiryHours(explicitHours?: number): number {
  if (explicitHours !== undefined && explicitHours > 0) return explicitHours;
  const envHours = process.env.VENUE_HOLD_EXPIRY_HOURS;
  if (envHours && envHours.trim() !== '') {
    const parsed = Number(envHours.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  throw new Error('VENUE_HOLD_EXPIRY_UNCONFIGURED');
}

export function mapQuoteToResponse(record: QuoteRecord): QuoteResponse {
  return QuoteResponseSchema.parse({
    id: record.id,
    reservationId: record.reservationId,
    version: record.version,
    status: record.status,
    currency: record.currency,
    lines: record.lines,
    subtotalMinor: record.subtotalMinor,
    depositRequiredMinor: record.depositRequiredMinor,
    termsContent: record.termsContent,
    expiresAt: record.expiresAt ? record.expiresAt.toISOString() : null,
    acceptedAt: record.acceptedAt ? record.acceptedAt.toISOString() : null,
    createdAt: record.createdAt.toISOString()
  });
}

export async function draftQuote(
  repository: QuotesRepository,
  rawInput: unknown
): Promise<QuoteResponse> {
  const input = CreateQuoteDraftSchema.parse(rawInput);
  const pricing = calculateQuoteSubtotal({ currency: input.currency, lines: input.lines });
  const depositRequired = resolveDepositRequired(
    pricing.subtotalMinor,
    input.depositCents,
    input.depositRatio
  );

  const latest = await repository.findLatestByReservation(input.reservationId);
  const nextVersion = latest ? latest.version + 1 : 1;

  const created = await repository.createDraft({
    reservationId: input.reservationId,
    version: nextVersion,
    status: 'DRAFT',
    currency: pricing.currency,
    lines: pricing.lines,
    subtotalMinor: pricing.subtotalMinor,
    depositRequiredMinor: depositRequired,
    termsContent: input.termsContent,
    expiresAt: null,
    acceptedAt: null
  });

  await repository.supersedeOlderDrafts(input.reservationId, created.id);
  return mapQuoteToResponse(created);
}

export async function sendQuote(
  repository: QuotesRepository,
  quoteId: string,
  rawInput: unknown
): Promise<QuoteResponse> {
  const input = SendQuoteSchema.parse(rawInput);
  const quote = await repository.findById(quoteId);
  if (!quote) {
    throw new Error('QUOTE_NOT_FOUND');
  }
  if (quote.status !== 'DRAFT') {
    throw new Error('ONLY_DRAFT_CAN_BE_SENT');
  }

  const hours = resolveExpiryHours(input.expiryHours);
  const expiresAt = new Date(Date.now() + hours * 3600 * 1000);
  const updated = await repository.updateStatus(quoteId, 'SENT', expiresAt);
  return mapQuoteToResponse(updated);
}

export interface ExtendedQuotesRepository extends QuotesRepository {
  findWithReservationCustomer(quoteId: string): Promise<{ quote: QuoteRecord; customerId: string } | null>;
  acceptQuoteTransaction(quoteId: string, userId: string, expectedVersion?: number, ipAddress?: string): Promise<QuoteRecord>;
}

export async function acceptCustomerQuote(
  repository: ExtendedQuotesRepository,
  quoteId: string,
  userId: string,
  rawInput: unknown,
  ipAddress?: string
): Promise<QuoteResponse> {
  const input = AcceptQuoteInputSchema.parse(rawInput);
  const data = await repository.findWithReservationCustomer(quoteId);

  if (!data) {
    throw new Error('QUOTE_NOT_FOUND');
  }

  if (data.customerId !== userId) {
    throw new Error('FORBIDDEN_QUOTE_OWNERSHIP');
  }

  const { quote } = data;

  if (quote.status !== 'SENT') {
    throw new Error('INVALID_QUOTE_STATUS');
  }

  if (quote.version !== input.expectedVersion) {
    throw new Error('VERSION_MISMATCH');
  }

  if (quote.expiresAt && quote.expiresAt.getTime() < Date.now()) {
    throw new Error('QUOTE_EXPIRED');
  }

  const accepted = await repository.acceptQuoteTransaction(quoteId, userId, input.expectedVersion, ipAddress);
  return mapQuoteToResponse(accepted);
}
