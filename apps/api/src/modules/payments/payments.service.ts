import crypto from 'node:crypto';
import {
  CheckoutSessionResponseSchema,
  CreateCheckoutSessionInputSchema,
  PaymentDetailResponseSchema,
  type CheckoutSessionResponse,
  type PaymentDetailResponse,
  type PaymentStatus,
  type QuoteStatus
} from '@eventhall/shared-types';
import {
  resolvePaymentProvider,
  resolveWebAppOrigin,
  type PaymentProviderAdapter
} from './payment-provider';

export type ReservationLifecycleStatus =
  | 'HELD'
  | 'AWAITING_PAYMENT'
  | 'CONFIRMED'
  | 'CANCELED'
  | 'COMPLETED'
  | 'EXPIRED';

export interface CheckoutQuoteContext {
  quoteId: string;
  reservationId: string;
  customerId: string;
  quoteStatus: QuoteStatus;
  quoteExpiresAt: Date | null;
  depositRequiredMinor: number;
  currency: string;
  reservationStatus: ReservationLifecycleStatus;
  holdExpiresAt: Date | null;
  settledDepositMinor: number;
}

export interface PaymentRecord {
  id: string;
  reservationId: string;
  quoteId: string | null;
  amountCents: number;
  currency: string;
  status: PaymentStatus;
  provider: string;
  providerSessionId: string;
  providerPaymentIntentId: string | null;
  checkoutUrl: string | null;
  idempotencyKey: string;
  requestFingerprint: string | null;
  createdAt: Date;
}

export interface PaymentWithCustomer extends PaymentRecord {
  customerId: string;
  reservationStatus: ReservationLifecycleStatus;
}

export interface PaymentsRepository {
  findByIdempotencyKey(idempotencyKey: string): Promise<PaymentWithCustomer | null>;
  findByIdWithCustomer(paymentId: string): Promise<PaymentWithCustomer | null>;
  findQuoteCheckoutContext(quoteId: string): Promise<CheckoutQuoteContext | null>;
  createPendingCheckoutPayment(input: {
    paymentId: string;
    reservationId: string;
    quoteId: string;
    userId: string;
    amountCents: number;
    currency: string;
    provider: string;
    providerSessionId: string;
    providerPaymentIntentId: string | null;
    checkoutUrl: string;
    idempotencyKey: string;
    requestFingerprint: string;
    ipAddress?: string;
  }): Promise<PaymentWithCustomer>;
}

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export function validateIdempotencyKey(rawKey: unknown): string {
  if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(rawKey.trim())) {
    throw new Error('INVALID_IDEMPOTENCY_KEY');
  }
  return rawKey.trim();
}

export function buildCheckoutFingerprint(userId: string, quoteId: string): string {
  return crypto
    .createHash('sha256')
    .update(userId + ':' + quoteId)
    .digest('hex');
}

export async function initiateDepositCheckout(
  repository: PaymentsRepository,
  params: {
    userId: string;
    rawBody: unknown;
    idempotencyKey: unknown;
    ipAddress?: string;
    provider?: PaymentProviderAdapter;
    env?: NodeJS.ProcessEnv;
  }
): Promise<CheckoutSessionResponse> {
  const key = validateIdempotencyKey(params.idempotencyKey);
  const input = CreateCheckoutSessionInputSchema.parse(params.rawBody);
  const fingerprint = buildCheckoutFingerprint(params.userId, input.quoteId);

  const existing = await repository.findByIdempotencyKey(key);
  if (existing) {
    if (existing.customerId !== params.userId || existing.requestFingerprint !== fingerprint) {
      throw new Error('IDEMPOTENCY_KEY_CONFLICT');
    }
    if (existing.status !== 'PENDING' || !existing.checkoutUrl || !existing.quoteId) {
      throw new Error('PAYMENT_ALREADY_FINALIZED');
    }
    if (
      existing.reservationStatus !== 'HELD' &&
      existing.reservationStatus !== 'AWAITING_PAYMENT'
    ) {
      throw new Error('RESERVATION_NOT_PAYABLE');
    }

    return CheckoutSessionResponseSchema.parse({
      paymentId: existing.id,
      reservationId: existing.reservationId,
      quoteId: existing.quoteId,
      provider: existing.provider,
      providerSessionId: existing.providerSessionId,
      checkoutUrl: existing.checkoutUrl,
      amountMinor: existing.amountCents,
      currency: existing.currency,
      status: 'PENDING',
      reservationStatus: existing.reservationStatus,
      replayed: true
    });
  }

  const context = await repository.findQuoteCheckoutContext(input.quoteId);
  if (!context) {
    throw new Error('QUOTE_NOT_FOUND');
  }
  if (context.customerId !== params.userId) {
    throw new Error('FORBIDDEN_QUOTE_OWNERSHIP');
  }
  if (context.quoteStatus !== 'ACCEPTED') {
    throw new Error('QUOTE_NOT_ACCEPTED');
  }

  const now = Date.now();
  if (context.quoteExpiresAt && context.quoteExpiresAt.getTime() <= now) {
    throw new Error('QUOTE_EXPIRED');
  }
  if (
    context.reservationStatus !== 'HELD' &&
    context.reservationStatus !== 'AWAITING_PAYMENT'
  ) {
    throw new Error('RESERVATION_NOT_PAYABLE');
  }
  if (context.holdExpiresAt && context.holdExpiresAt.getTime() <= now) {
    throw new Error('HOLD_EXPIRED');
  }
  if (context.depositRequiredMinor <= 0) {
    throw new Error('NO_DEPOSIT_REQUIRED');
  }
  if (context.settledDepositMinor >= context.depositRequiredMinor) {
    throw new Error('DEPOSIT_ALREADY_PAID');
  }

  // Do not collect new Stripe payments while the live confirmation path is unsafe.
  if (!params.provider && (params.env ?? process.env).PAYMENT_PROVIDER?.trim().toLowerCase() === 'stripe') {
    throw new Error('STRIPE_CHECKOUT_PAUSED');
  }
  const adapter = params.provider || resolvePaymentProvider(params.env);
  const paymentId = crypto.randomUUID();
  const origin = resolveWebAppOrigin(params.env);
  const session = await adapter.createCheckoutSession({
    paymentId,
    reservationId: context.reservationId,
    quoteId: context.quoteId,
    amountMinor: context.depositRequiredMinor,
    currency: context.currency,
    idempotencyKey: key,
    successUrl: origin + '/portal/quotes/' + context.quoteId + '?checkout=returned',
    cancelUrl: origin + '/portal/quotes/' + context.quoteId + '?checkout=cancelled'
  });

  const saved = await repository.createPendingCheckoutPayment({
    paymentId,
    reservationId: context.reservationId,
    quoteId: context.quoteId,
    userId: params.userId,
    amountCents: context.depositRequiredMinor,
    currency: context.currency,
    provider: session.provider,
    providerSessionId: session.providerSessionId,
    providerPaymentIntentId: session.providerPaymentIntentId ?? null,
    checkoutUrl: session.checkoutUrl,
    idempotencyKey: key,
    requestFingerprint: fingerprint,
    ipAddress: params.ipAddress
  });

  if (
    saved.reservationStatus !== 'HELD' &&
    saved.reservationStatus !== 'AWAITING_PAYMENT'
  ) {
    throw new Error('RESERVATION_NOT_PAYABLE');
  }

  return CheckoutSessionResponseSchema.parse({
    paymentId: saved.id,
    reservationId: saved.reservationId,
    quoteId: saved.quoteId || context.quoteId,
    provider: saved.provider,
    providerSessionId: saved.providerSessionId,
    checkoutUrl: saved.checkoutUrl || session.checkoutUrl,
    amountMinor: saved.amountCents,
    currency: saved.currency,
    status: 'PENDING',
    reservationStatus: saved.reservationStatus,
    replayed: false
  });
}

export async function getCustomerPaymentStatus(
  repository: PaymentsRepository,
  paymentId: string,
  caller: { sub: string; role: string }
): Promise<PaymentDetailResponse> {
  const payment = await repository.findByIdWithCustomer(paymentId);
  if (!payment) {
    throw new Error('PAYMENT_NOT_FOUND');
  }

  const isOwner = payment.customerId === caller.sub;
  const isStaff = ['SUPER_ADMIN', 'VENUE_MANAGER', 'FINANCE'].includes(caller.role);
  if (!isOwner && !isStaff) {
    throw new Error('FORBIDDEN_PAYMENT_ACCESS');
  }

  return PaymentDetailResponseSchema.parse({
    paymentId: payment.id,
    reservationId: payment.reservationId,
    quoteId: payment.quoteId,
    provider: payment.provider,
    providerSessionId: payment.providerSessionId,
    amountMinor: payment.amountCents,
    currency: payment.currency,
    status: payment.status,
    reservationStatus: payment.reservationStatus,
    createdAt: payment.createdAt.toISOString()
  });
}
