import assert from 'node:assert/strict';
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
