import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { initiateDepositCheckout, type PaymentsRepository } from '../src/modules/payments/payments.service';
import { computeStripeHmac } from '../src/modules/payments/stripe-webhook.service';
import { createPaymentWebhookRouter } from '../src/modules/payments/webhook.routes';

test('production checkout cannot initiate Stripe payments while confirmation is unsafe', async () => {
  let created = false;
  const repository: PaymentsRepository = {
    async findByIdempotencyKey() { return null; },
    async findByIdWithCustomer() { return null; },
    async findQuoteCheckoutContext(quoteId) {
      return {
        quoteId, reservationId: '22222222-2222-4222-8222-222222222222',
        customerId: '33333333-3333-4333-8333-333333333333',
        quoteStatus: 'ACCEPTED', quoteExpiresAt: new Date(Date.now() + 60000),
        depositRequiredMinor: 10000, currency: 'USD',
        reservationStatus: 'AWAITING_PAYMENT', holdExpiresAt: new Date(Date.now() + 60000),
        settledDepositMinor: 0
      };
    },
    async createPendingCheckoutPayment() { created = true; throw new Error("Should not reach database"); }
  };
  await assert.rejects(
    initiateDepositCheckout(repository, {
      userId: '33333333-3333-4333-8333-333333333333',
      rawBody: { quoteId: '11111111-1111-4111-8111-111111111111' },
      idempotencyKey: 'batch20safety_123456', env: { PAYMENT_PROVIDER: 'stripe' }
    }),
    /STRIPE_CHECKOUT_PAUSED/
  );
  assert.equal(created, false);
});

test('default webhook returns 503 before claiming an event or confirming a booking', async () => {
  const previous = process.env.STRIPE_WEBHOOK_SECRET;
  const secret = 'whsec_batch20_test_not_a_real_key';
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  try {
    const app = express();
    app.use('/api/v1/webhooks/payment-provider', express.raw({ type: 'application/json' }));
    app.use('/api/v1/webhooks/payment-provider', createPaymentWebhookRouter());
    const payload = JSON.stringify({
      id: 'evt_batch20_safety', type: 'checkout.session.completed',
      data: { object: { id: "cs_test_batch20", payment_status: "paid", amount_total: 10000, currency: "usd" } }
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = 't=' + timestamp + ',v1=' + computeStripeHmac(payload, timestamp, secret);
    const response = await request(app)
      .post('/api/v1/webhooks/payment-provider')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', signature)
      .send(payload);
    assert.equal(response.status, 503);
    assert.equal(response.body.error.code, 'STRIPE_CONFIRMATION_PAUSED');
  } finally {
    if (previous === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = previous;
  }
});
