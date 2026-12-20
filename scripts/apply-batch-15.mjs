#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknownArgs = args.filter((arg) => arg !== '--dry-run' && arg !== '--force');
if (unknownArgs.length > 0) {
  console.error('Unknown argument(s): ' + unknownArgs.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
if (!fs.existsSync(path.join(root, 'apps', 'api', 'src', 'app.ts'))) {
  console.error('Run this from the EventHall project root. apps/api/src/app.ts was not found.');
  process.exit(1);
}

const newFiles = new Map([
  [
    'packages/shared-types/src/payments.ts',
    `import { z } from 'zod';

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
`
  ],
  [
    'packages/database/prisma/migrations/2_payments_checkout_and_quote_expiry/migration.sql',
    `-- Sync Batch 14 nullable quote expiry with PostgreSQL schema
ALTER TABLE "quotes" ALTER COLUMN "expires_at" DROP NOT NULL;

-- Extend payments table for provider-agnostic checkout sessions and idempotency
ALTER TABLE "payments"
  ADD COLUMN "quote_id" UUID,
  ADD COLUMN "provider" VARCHAR(50) NOT NULL DEFAULT 'unconfigured',
  ADD COLUMN "currency" CHAR(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN "checkout_url" TEXT,
  ADD COLUMN "request_fingerprint" TEXT,
  ADD COLUMN "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_quote_id_fkey"
  FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "payments_reservation_id_status_idx" ON "payments"("reservation_id", "status");
`
  ],
  [
    'apps/api/src/modules/payments/payment-provider.ts',
    `import crypto from 'node:crypto';

export interface CreateProviderCheckoutParams {
  paymentId: string;
  reservationId: string;
  quoteId: string;
  amountMinor: number;
  currency: string;
  idempotencyKey: string;
  successUrl: string;
  cancelUrl: string;
}

export interface ProviderCheckoutResult {
  provider: string;
  providerSessionId: string;
  providerPaymentIntentId?: string | null;
  checkoutUrl: string;
}

export interface PaymentProviderAdapter {
  readonly name: string;
  createCheckoutSession(params: CreateProviderCheckoutParams): Promise<ProviderCheckoutResult>;
}

export const sandboxPaymentProvider: PaymentProviderAdapter = {
  name: 'sandbox',
  async createCheckoutSession(params: CreateProviderCheckoutParams): Promise<ProviderCheckoutResult> {
    const token = crypto.randomUUID();
    const providerSessionId = 'sbx_sess_' + token;
    const base = params.successUrl.split('?')[0] || 'http://localhost:3000/portal';
    return {
      provider: 'sandbox',
      providerSessionId,
      providerPaymentIntentId: null,
      checkoutUrl: base + '?sandbox_session=' + encodeURIComponent(providerSessionId)
    };
  }
};

export function resolvePaymentProvider(env: NodeJS.ProcessEnv = process.env): PaymentProviderAdapter {
  const configured = (env.PAYMENT_PROVIDER || '').trim().toLowerCase();
  if (!configured || configured === 'unconfigured') {
    throw new Error('PAYMENT_PROVIDER_UNCONFIGURED');
  }
  if (configured === 'sandbox') {
    if (env.NODE_ENV === 'production') {
      throw new Error('SANDBOX_PROVIDER_FORBIDDEN_IN_PRODUCTION');
    }
    return sandboxPaymentProvider;
  }
  throw new Error('UNSUPPORTED_PAYMENT_PROVIDER');
}

export function resolveWebAppOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.WEB_APP_ORIGIN || '').trim();
  if (!raw) return 'http://localhost:3000';
  return raw.replace(/\\/+$/, '');
}
`
  ],
  [
    'apps/api/src/modules/payments/payments.service.ts',
    `import crypto from 'node:crypto';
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
`
  ],
  [
    'apps/api/src/modules/payments/payments-prisma.repository.ts',
    `import { prisma } from '@eventhall/database';
import type { QuoteStatus, PaymentStatus } from '@eventhall/shared-types';
import type {
  CheckoutQuoteContext,
  PaymentsRepository,
  PaymentWithCustomer,
  ReservationLifecycleStatus
} from './payments.service';

function mapPaymentRow(row: any): PaymentWithCustomer {
  return {
    id: row.id,
    reservationId: row.reservationId,
    quoteId: row.quoteId ?? null,
    amountCents: row.amountCents,
    currency: (row.currency || 'USD').trim(),
    status: row.status as PaymentStatus,
    provider: row.provider,
    providerSessionId: row.providerSessionId,
    providerPaymentIntentId: row.providerPaymentIntentId ?? null,
    checkoutUrl: row.checkoutUrl ?? null,
    idempotencyKey: row.idempotencyKey,
    requestFingerprint: row.requestFingerprint ?? null,
    createdAt: row.createdAt,
    customerId: row.reservation.customerId,
    reservationStatus: row.reservation.status as ReservationLifecycleStatus
  };
}

export const prismaPaymentsRepository: PaymentsRepository = {
  async findByIdempotencyKey(idempotencyKey: string): Promise<PaymentWithCustomer | null> {
    const row = await (prisma as any).payment.findUnique({
      where: { idempotencyKey },
      include: {
        reservation: {
          select: { customerId: true, status: true }
        }
      }
    });
    if (!row) return null;
    return mapPaymentRow(row);
  },

  async findByIdWithCustomer(paymentId: string): Promise<PaymentWithCustomer | null> {
    const row = await (prisma as any).payment.findUnique({
      where: { id: paymentId },
      include: {
        reservation: {
          select: { customerId: true, status: true }
        }
      }
    });
    if (!row) return null;
    return mapPaymentRow(row);
  },

  async findQuoteCheckoutContext(quoteId: string): Promise<CheckoutQuoteContext | null> {
    const row = await (prisma as any).quote.findUnique({
      where: { id: quoteId },
      include: {
        reservation: {
          select: {
            id: true,
            customerId: true,
            status: true,
            holdExpiresAt: true,
            depositPaidCents: true
          }
        }
      }
    });
    if (!row) return null;

    return {
      quoteId: row.id,
      reservationId: row.reservation.id,
      customerId: row.reservation.customerId,
      quoteStatus: row.status as QuoteStatus,
      quoteExpiresAt: row.expiresAt,
      depositRequiredMinor: row.depositCents,
      currency: 'USD',
      reservationStatus: row.reservation.status as ReservationLifecycleStatus,
      holdExpiresAt: row.reservation.holdExpiresAt,
      settledDepositMinor: row.reservation.depositPaidCents
    };
  },

  async createPendingCheckoutPayment(input): Promise<PaymentWithCustomer> {
    return await (prisma as any).$transaction(async (tx: any) => {
      const created = await tx.payment.create({
        data: {
          id: input.paymentId,
          reservationId: input.reservationId,
          quoteId: input.quoteId,
          amountCents: input.amountCents,
          currency: input.currency,
          status: 'PENDING',
          provider: input.provider,
          providerSessionId: input.providerSessionId,
          providerPaymentIntentId: input.providerPaymentIntentId,
          checkoutUrl: input.checkoutUrl,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: input.requestFingerprint
        },
        include: {
          reservation: {
            select: { customerId: true, status: true }
          }
        }
      });

      // Move HELD reservation to AWAITING_PAYMENT without ever confirming it
      if (created.reservation.status === 'HELD') {
        const updatedReservation = await tx.reservation.update({
          where: { id: input.reservationId },
          data: { status: 'AWAITING_PAYMENT' },
          select: { status: true }
        });
        created.reservation.status = updatedReservation.status;
      }

      await tx.auditLog.create({
        data: {
          userId: input.userId,
          action: 'PAYMENT_CHECKOUT_INITIATED',
          entityType: 'PAYMENT',
          entityId: created.id,
          newData: {
            reservationId: input.reservationId,
            quoteId: input.quoteId,
            provider: input.provider,
            amountCents: input.amountCents,
            currency: input.currency
          },
          ipAddress: input.ipAddress || null,
          reason: 'Customer initiated hosted deposit checkout session'
        }
      });

      return mapPaymentRow(created);
    });
  }
};
`
  ],
  [
    'apps/api/src/modules/payments/payments.routes.ts',
    `import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/auth.middleware';
import type { PaymentProviderAdapter } from './payment-provider';
import { prismaPaymentsRepository } from './payments-prisma.repository';
import {
  getCustomerPaymentStatus,
  initiateDepositCheckout,
  type PaymentsRepository
} from './payments.service';

const UuidSchema = z.string().uuid();

function mapCheckoutError(error: unknown, res: Response, next: NextFunction): void {
  const err = error as { name?: string; message?: string };
  if (err?.name === 'ZodError') {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: err.message || 'Invalid input.' } });
    return;
  }

  switch (err?.message) {
    case 'INVALID_IDEMPOTENCY_KEY':
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Idempotency-Key header (8-128 alphanumeric, underscore, or dash chars) is required.'
        }
      });
      return;
    case 'QUOTE_NOT_FOUND':
    case 'PAYMENT_NOT_FOUND':
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Requested record was not found.' } });
      return;
    case 'FORBIDDEN_QUOTE_OWNERSHIP':
    case 'FORBIDDEN_PAYMENT_ACCESS':
      res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'You do not have permission to access this payment resource.' }
      });
      return;
    case 'IDEMPOTENCY_KEY_CONFLICT':
      res.status(409).json({
        error: { code: 'IDEMPOTENCY_KEY_CONFLICT', message: 'Idempotency-Key was already used for another request.' }
      });
      return;
    case 'QUOTE_NOT_ACCEPTED':
      res.status(409).json({
        error: { code: 'QUOTE_NOT_ACCEPTED', message: 'Quote terms must be accepted before deposit checkout.' }
      });
      return;
    case 'QUOTE_EXPIRED':
      res.status(409).json({
        error: { code: 'QUOTE_EXPIRED', message: 'This quote has expired. Request an updated quote from venue staff.' }
      });
      return;
    case 'HOLD_EXPIRED':
      res.status(409).json({
        error: { code: 'HOLD_EXPIRED', message: 'The reservation hold has expired. Contact staff to re-check availability.' }
      });
      return;
    case 'NO_DEPOSIT_REQUIRED':
      res.status(409).json({
        error: { code: 'NO_DEPOSIT_REQUIRED', message: 'This quote requires no deposit; proceed with staff approval.' }
      });
      return;
    case 'DEPOSIT_ALREADY_PAID':
    case 'PAYMENT_ALREADY_FINALIZED':
    case 'RESERVATION_NOT_PAYABLE':
      res.status(409).json({
        error: { code: err.message, message: 'Checkout cannot be initiated for the current reservation or payment state.' }
      });
      return;
    case 'PAYMENT_PROVIDER_UNCONFIGURED':
    case 'UNSUPPORTED_PAYMENT_PROVIDER':
    case 'SANDBOX_PROVIDER_FORBIDDEN_IN_PRODUCTION':
      res.status(503).json({
        error: {
          code: err.message,
          message: 'Online payment provider is not configured for this environment.'
        }
      });
      return;
    default:
      next(error);
  }
}

export function createPortalPaymentsRouter(
  repository: PaymentsRepository = prismaPaymentsRepository,
  provider?: PaymentProviderAdapter
): Router {
  const router = Router();
  router.use(requireAuth);

  router.post('/checkout', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const caller = req.user!;
      const idempotencyKey = req.header('Idempotency-Key');
      const ipAddress = req.ip || req.socket.remoteAddress;

      const session = await initiateDepositCheckout(repository, {
        userId: caller.sub,
        rawBody: req.body,
        idempotencyKey,
        ipAddress,
        provider
      });

      res.status(session.replayed ? 200 : 201).json({ checkout: session });
    } catch (error) {
      mapCheckoutError(error, res, next);
    }
  });

  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsedId = UuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Payment id must be a UUID.' } });
        return;
      }

      const detail = await getCustomerPaymentStatus(repository, parsedId.data, req.user!);
      res.status(200).json({ payment: detail });
    } catch (error) {
      mapCheckoutError(error, res, next);
    }
  });

  return router;
}

export const portalPaymentsRouter = createPortalPaymentsRouter();
`
  ],
  [
    'apps/api/test/payments-checkout.test.ts',
    `import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { signToken } from '../src/modules/auth/auth.service';
import { errorHandler } from '../src/shared/errors';
import {
  sandboxPaymentProvider,
  type PaymentProviderAdapter
} from '../src/modules/payments/payment-provider';
import { createPortalPaymentsRouter } from '../src/modules/payments/payments.routes';
import type {
  CheckoutQuoteContext,
  PaymentsRepository,
  PaymentWithCustomer
} from '../src/modules/payments/payments.service';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const RES_ID = '33333333-3333-4333-8333-333333333333';
const QUOTE_ID = '44444444-4444-4444-8444-444444444444';

const aliceToken = signToken({
  sub: ALICE_ID,
  email: 'alice@example.com',
  role: 'CUSTOMER',
  fullName: 'Alice Customer'
});

const bobToken = signToken({
  sub: BOB_ID,
  email: 'bob@example.com',
  role: 'CUSTOMER',
  fullName: 'Bob Customer'
});

function createMemoryPaymentsRepo(
  initialContext: CheckoutQuoteContext | null
): {
  repo: PaymentsRepository;
  stored: Map<string, PaymentWithCustomer>;
} {
  const stored = new Map<string, PaymentWithCustomer>();
  const byKey = new Map<string, PaymentWithCustomer>();

  const repo: PaymentsRepository = {
    async findByIdempotencyKey(key) {
      return byKey.get(key) || null;
    },
    async findByIdWithCustomer(id) {
      return stored.get(id) || null;
    },
    async findQuoteCheckoutContext(quoteId) {
      if (!initialContext || initialContext.quoteId !== quoteId) return null;
      return initialContext;
    },
    async createPendingCheckoutPayment(input) {
      const nextStatus =
        initialContext && initialContext.reservationStatus === 'HELD'
          ? 'AWAITING_PAYMENT'
          : initialContext?.reservationStatus || 'AWAITING_PAYMENT';
      if (initialContext) {
        initialContext.reservationStatus = nextStatus;
      }
      const record: PaymentWithCustomer = {
        id: input.paymentId,
        reservationId: input.reservationId,
        quoteId: input.quoteId,
        amountCents: input.amountCents,
        currency: input.currency,
        status: 'PENDING',
        provider: input.provider,
        providerSessionId: input.providerSessionId,
        providerPaymentIntentId: input.providerPaymentIntentId,
        checkoutUrl: input.checkoutUrl,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: input.requestFingerprint,
        createdAt: new Date(),
        customerId: initialContext ? initialContext.customerId : ALICE_ID,
        reservationStatus: nextStatus
      };
      stored.set(record.id, record);
      byKey.set(record.idempotencyKey, record);
      return record;
    }
  };

  return { repo, stored };
}

function makeContext(overrides: Partial<CheckoutQuoteContext> = {}): CheckoutQuoteContext {
  return {
    quoteId: QUOTE_ID,
    reservationId: RES_ID,
    customerId: ALICE_ID,
    quoteStatus: 'ACCEPTED',
    quoteExpiresAt: new Date(Date.now() + 3600 * 1000),
    depositRequiredMinor: 50000,
    currency: 'USD',
    reservationStatus: 'HELD',
    holdExpiresAt: new Date(Date.now() + 3600 * 1000),
    settledDepositMinor: 0,
    ...overrides
  };
}

function appFor(repo: PaymentsRepository, provider?: PaymentProviderAdapter) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/portal/me/payments', createPortalPaymentsRouter(repo, provider));
  app.use(errorHandler);
  return app;
}

test('POST /api/v1/portal/me/payments/checkout rejects unauthenticated requests with 401', async () => {
  const { repo } = createMemoryPaymentsRepo(makeContext());
  const res = await request(appFor(repo, sandboxPaymentProvider))
    .post('/api/v1/portal/me/payments/checkout')
    .set('Idempotency-Key', 'idem_key_12345678')
    .send({ quoteId: QUOTE_ID });

  assert.equal(res.status, 401);
});

test('POST /api/v1/portal/me/payments/checkout requires a valid Idempotency-Key', async () => {
  const { repo } = createMemoryPaymentsRepo(makeContext());
  const res = await request(appFor(repo, sandboxPaymentProvider))
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .send({ quoteId: QUOTE_ID });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('POST /api/v1/portal/me/payments/checkout forbids non-owner customer with 403', async () => {
  const { repo } = createMemoryPaymentsRepo(makeContext());
  const res = await request(appFor(repo, sandboxPaymentProvider))
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + bobToken)
    .set('Idempotency-Key', 'idem_key_bob_1234')
    .send({ quoteId: QUOTE_ID });

  assert.equal(res.status, 403);
});

test('checkout rejects unaccepted quote with 409 QUOTE_NOT_ACCEPTED', async () => {
  const { repo } = createMemoryPaymentsRepo(makeContext({ quoteStatus: 'SENT' }));
  const res = await request(appFor(repo, sandboxPaymentProvider))
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .set('Idempotency-Key', 'idem_key_sent_1234')
    .send({ quoteId: QUOTE_ID });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'QUOTE_NOT_ACCEPTED');
});

test('checkout rejects expired quote and expired hold with 409', async () => {
  const expiredQuote = createMemoryPaymentsRepo(
    makeContext({ quoteExpiresAt: new Date(Date.now() - 1000) })
  );
  const res1 = await request(appFor(expiredQuote.repo, sandboxPaymentProvider))
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .set('Idempotency-Key', 'idem_key_exp_q_123')
    .send({ quoteId: QUOTE_ID });

  assert.equal(res1.status, 409);
  assert.equal(res1.body.error.code, 'QUOTE_EXPIRED');

  const expiredHold = createMemoryPaymentsRepo(
    makeContext({ holdExpiresAt: new Date(Date.now() - 1000) })
  );
  const res2 = await request(appFor(expiredHold.repo, sandboxPaymentProvider))
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .set('Idempotency-Key', 'idem_key_exp_h_123')
    .send({ quoteId: QUOTE_ID });

  assert.equal(res2.status, 409);
  assert.equal(res2.body.error.code, 'HOLD_EXPIRED');
});

test('checkout rejects zero-deposit quote with 409 NO_DEPOSIT_REQUIRED', async () => {
  const { repo } = createMemoryPaymentsRepo(makeContext({ depositRequiredMinor: 0 }));
  const res = await request(appFor(repo, sandboxPaymentProvider))
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .set('Idempotency-Key', 'idem_key_nodep_123')
    .send({ quoteId: QUOTE_ID });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'NO_DEPOSIT_REQUIRED');
});

test('checkout fails with 503 when PAYMENT_PROVIDER is not configured', async () => {
  const previous = process.env.PAYMENT_PROVIDER;
  delete process.env.PAYMENT_PROVIDER;

  try {
    const { repo } = createMemoryPaymentsRepo(makeContext());
    const res = await request(appFor(repo))
      .post('/api/v1/portal/me/payments/checkout')
      .set('Authorization', 'Bearer ' + aliceToken)
      .set('Idempotency-Key', 'idem_key_unconf_12')
      .send({ quoteId: QUOTE_ID });

    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'PAYMENT_PROVIDER_UNCONFIGURED');
  } finally {
    if (previous !== undefined) process.env.PAYMENT_PROVIDER = previous;
  }
});

test('checkout creates PENDING payment without confirming reservation', async () => {
  let providerCalls = 0;
  const spyProvider: PaymentProviderAdapter = {
    name: 'sandbox',
    async createCheckoutSession(params) {
      providerCalls += 1;
      return sandboxPaymentProvider.createCheckoutSession(params);
    }
  };

  const { repo } = createMemoryPaymentsRepo(makeContext());
  const res = await request(appFor(repo, spyProvider))
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .set('Idempotency-Key', 'idem_key_valid_123')
    .send({ quoteId: QUOTE_ID });

  assert.equal(res.status, 201);
  assert.equal(providerCalls, 1);
  assert.equal(res.body.checkout.status, 'PENDING');
  assert.equal(res.body.checkout.amountMinor, 50000);
  assert.equal(res.body.checkout.reservationStatus, 'AWAITING_PAYMENT');
  assert.equal(res.body.checkout.replayed, false);
});

test('replaying same Idempotency-Key returns same checkout; different quote returns 409', async () => {
  let providerCalls = 0;
  const spyProvider: PaymentProviderAdapter = {
    name: 'sandbox',
    async createCheckoutSession(params) {
      providerCalls += 1;
      return sandboxPaymentProvider.createCheckoutSession(params);
    }
  };

  const { repo } = createMemoryPaymentsRepo(makeContext());
  const app = appFor(repo, spyProvider);

  const first = await request(app)
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .set('Idempotency-Key', 'idem_key_replay_12')
    .send({ quoteId: QUOTE_ID });

  assert.equal(first.status, 201);
  assert.equal(providerCalls, 1);

  const replay = await request(app)
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .set('Idempotency-Key', 'idem_key_replay_12')
    .send({ quoteId: QUOTE_ID });

  assert.equal(replay.status, 200);
  assert.equal(providerCalls, 1);
  assert.equal(replay.body.checkout.replayed, true);
  assert.equal(replay.body.checkout.paymentId, first.body.checkout.paymentId);

  const conflict = await request(app)
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .set('Idempotency-Key', 'idem_key_replay_12')
    .send({ quoteId: '55555555-5555-4555-8555-555555555555' });

  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'IDEMPOTENCY_KEY_CONFLICT');
});

test('GET /api/v1/portal/me/payments/:id returns authoritative status for owner only', async () => {
  const { repo } = createMemoryPaymentsRepo(makeContext());
  const app = appFor(repo, sandboxPaymentProvider);

  const created = await request(app)
    .post('/api/v1/portal/me/payments/checkout')
    .set('Authorization', 'Bearer ' + aliceToken)
    .set('Idempotency-Key', 'idem_key_poll_1234')
    .send({ quoteId: QUOTE_ID });

  const paymentId = created.body.checkout.paymentId;

  const forbidden = await request(app)
    .get('/api/v1/portal/me/payments/' + paymentId)
    .set('Authorization', 'Bearer ' + bobToken);
  assert.equal(forbidden.status, 403);

  const ok = await request(app)
    .get('/api/v1/portal/me/payments/' + paymentId)
    .set('Authorization', 'Bearer ' + aliceToken);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.payment.status, 'PENDING');
  assert.equal(ok.body.payment.reservationStatus, 'AWAITING_PAYMENT');
});
`
  ]
]);

function insideRoot(target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function resolveSafeTarget(relativePath) {
  if (!relativePath || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw new Error('Invalid or absolute manifest path: ' + relativePath);
  }
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Traversal or ambiguous manifest path: ' + relativePath);
  }
  const target = path.resolve(root, ...parts);
  if (!insideRoot(target)) {
    throw new Error('Target escapes project root: ' + relativePath);
  }

  let ancestor = path.dirname(target);
  while (!fs.existsSync(ancestor)) {
    const next = path.dirname(ancestor);
    if (next === ancestor) throw new Error('Cannot resolve parent directory: ' + relativePath);
    ancestor = next;
  }
  if (!insideRoot(fs.realpathSync(ancestor))) {
    throw new Error('Parent symlink escapes project root: ' + relativePath);
  }
  return target;
}

function backupName(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = target + '.bak-' + stamp + '-' + String(suffix);
    suffix += 1;
  }
  return candidate;
}

function newline(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function patchIndex(text) {
  if (text.includes("from './payments'") || text.includes('from "./payments"')) return text;
  const nl = newline(text);
  return text.replace(/\s*$/, '') + nl + "export * from './payments';" + nl;
}

function patchApp(text) {
  if (text.includes('portalPaymentsRouter')) return text;
  const nl = newline(text);
  const lines = text.split(/\r?\n/);
  const lastImport = lines.reduce((acc, line, idx) => (line.startsWith('import ') ? idx : acc), -1);
  if (lastImport < 0) {
    throw new Error('Could not patch apps/api/src/app.ts: no import lines found.');
  }
  lines.splice(lastImport + 1, 0, "import { portalPaymentsRouter } from './modules/payments/payments.routes';");

  const notFoundIdx = lines.findIndex((line) => line.includes('notFoundHandler') && line.includes('app.use'));
  if (notFoundIdx < 0) {
    throw new Error('Could not patch apps/api/src/app.ts: notFoundHandler mount not found.');
  }
  lines.splice(notFoundIdx, 0, "app.use('/api/v1/portal/me/payments', portalPaymentsRouter);");
  return lines.join(nl);
}

function patchPackage(text) {
  const pkg = JSON.parse(text);
  if (!pkg.scripts || typeof pkg.scripts.test !== 'string') {
    throw new Error('apps/api/package.json has no test script.');
  }
  if (!pkg.scripts.test.includes('test/payments-checkout.test.ts')) {
    pkg.scripts.test = pkg.scripts.test + ' test/payments-checkout.test.ts';
  }
  return JSON.stringify(pkg, null, 2) + '\n';
}

function patchSchema(text) {
  if (text.includes('providerSessionId') && text.includes('requestFingerprint')) {
    return text;
  }
  const nl = newline(text);
  let next = text;

  const quoteAnchor = '  termsContent  String      @map("terms_content")';
  if (!next.includes('payments      Payment[]') && next.includes(quoteAnchor)) {
    next = next.replace(
      '  @@unique([reservationId, version])',
      '  payments      Payment[]' + nl + nl + '  @@unique([reservationId, version])'
    );
  }

  const paymentBlockRegex = /model Payment \{[\s\S]*?\r?\n\}/;
  if (!paymentBlockRegex.test(next)) {
    throw new Error('Could not patch packages/database/prisma/schema.prisma: model Payment block not found.');
  }

  const replacement = [
    'model Payment {',
    '  id                      String        @id @default(uuid()) @db.Uuid',
    '  reservationId           String        @map("reservation_id") @db.Uuid',
    '  reservation             Reservation   @relation(fields: [reservationId], references: [id])',
    '  quoteId                 String?       @map("quote_id") @db.Uuid',
    '  quote                   Quote?        @relation(fields: [quoteId], references: [id], onDelete: SetNull)',
    '  amountCents             Int           @map("amount_cents")',
    '  currency                String        @default("USD") @db.Char(3)',
    '  status                  PaymentStatus @default(PENDING)',
    '  provider                String        @default("unconfigured") @db.VarChar(50)',
    '  providerSessionId       String        @unique @map("provider_session_id")',
    '  providerPaymentIntentId String?       @unique @map("provider_payment_intent_id")',
    '  checkoutUrl             String?       @map("checkout_url")',
    '  idempotencyKey          String        @unique @map("idempotency_key")',
    '  requestFingerprint      String?       @map("request_fingerprint")',
    '  createdAt               DateTime      @default(now()) @map("created_at") @db.Timestamptz',
    '  updatedAt               DateTime      @updatedAt @map("updated_at") @db.Timestamptz',
    '',
    '  @@index([reservationId, status])',
    '  @@map("payments")',
    '}'
  ].join(nl);

  next = next.replace(paymentBlockRegex, replacement);
  return next;
}

function main() {
  const created = [...newFiles.keys()].map((rel) => [rel, resolveSafeTarget(rel)]);
  const patchSpecs = [
    ['packages/shared-types/src/index.ts', resolveSafeTarget('packages/shared-types/src/index.ts'), patchIndex],
    ['packages/database/prisma/schema.prisma', resolveSafeTarget('packages/database/prisma/schema.prisma'), patchSchema],
    ['apps/api/src/app.ts', resolveSafeTarget('apps/api/src/app.ts'), patchApp],
    ['apps/api/package.json', resolveSafeTarget('apps/api/package.json'), patchPackage]
  ];

  console.log('EventHall Batch 15 targets from ' + root + ':');
  for (const [rel, target] of created) {
    console.log('  ' + rel + ' — ' + (fs.existsSync(target) ? 'exists' : 'new'));
  }
  for (const [rel, target] of patchSpecs) {
    console.log('  ' + rel + ' — patch ' + (fs.existsSync(target) ? 'existing' : 'MISSING'));
  }

  const missingPatches = patchSpecs.filter(([, target]) => !fs.existsSync(target));
  if (missingPatches.length > 0) {
    console.error('Required files are missing. No files were written.');
    for (const [rel] of missingPatches) console.error('  ' + rel);
    process.exitCode = 1;
    return;
  }

  const nonRegular = [...created, ...patchSpecs].filter(([, target]) => {
    if (!fs.existsSync(target)) return false;
    const stat = fs.lstatSync(target);
    return !stat.isFile() || stat.isSymbolicLink();
  });
  if (nonRegular.length > 0) {
    console.error('Refusing to overwrite non-regular file or symlink.');
    for (const [rel] of nonRegular) console.error('  ' + rel);
    process.exitCode = 1;
    return;
  }

  const existingNew = created.filter(([, target]) => fs.existsSync(target));
  if ((existingNew.length > 0 || !force)) {
    if (existingNew.length > 0 && !force) {
      console.error('Existing files found; stopped without writing. Re-run with --force to back up and replace:');
      for (const [rel] of existingNew) console.error('  ' + rel);
    } else if (!force) {
      console.error('This batch patches existing files. Re-run with --force to create backups first.');
    }
    process.exitCode = 1;
    return;
  }

  const patched = patchSpecs.map(([rel, target, fn]) => {
    const current = fs.readFileSync(target, 'utf8');
    return [rel, target, fn(current)];
  });

  const backups = [
    ...existingNew.map(([rel, target]) => [rel, target, backupName(target)]),
    ...patchSpecs.map(([rel, target]) => [rel, target, backupName(target)])
  ];

  if (dryRun) {
    console.log('Backups that --force would create:');
    for (const [rel, , backup] of backups) {
      console.log('  ' + rel + ' -> ' + path.relative(root, backup));
    }
    console.log('[DRY RUN] No files written.');
    return;
  }

  try {
    for (const [rel, target, backup] of backups) {
      fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
      console.log('Backup: ' + rel + ' -> ' + path.relative(root, backup));
    }
    for (const [rel, target] of created) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, newFiles.get(rel), { encoding: 'utf8', flag: force ? 'w' : 'wx' });
      console.log('Wrote: ' + rel);
    }
    for (const [rel, target, nextContent] of patched) {
      fs.writeFileSync(target, nextContent, { encoding: 'utf8' });
      console.log('Patched: ' + rel);
    }
    console.log('Batch 15 written successfully.');
  } catch (error) {
    console.error('Write failed. Backups were retained where created.');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}