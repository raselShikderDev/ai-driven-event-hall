import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { computeStripeHmac, type WebhookHandlerRepository } from '../src/modules/payments/stripe-webhook.service';
import { createPaymentWebhookRouter } from '../src/modules/payments/webhook.routes';

const TEST_SECRET = 'whsec_test_secret_for_tests_123456';

function createMockRepo(): WebhookHandlerRepository & {
  processedEvents: Set<string>;
  confirmedReservations: string[];
} {
  const processedEvents = new Set<string>();
  const confirmedReservations: string[] = [];

  return {
    processedEvents,
    confirmedReservations,
    async isEventProcessed(eventId: string) {
      return processedEvents.has(eventId);
    },
    async recordProcessedEvent(eventId: string) {
      processedEvents.add(eventId);
    },
    async findPaymentByProviderSession(sessionId: string) {
      if (sessionId === 'cs_valid_123') {
        return {
          paymentId: 'pay-uuid-1',
          reservationId: 'res-uuid-1',
          quoteId: 'quote-uuid-1',
          amountCents: 50000,
          status: 'PENDING',
          depositRequiredCents: 50000,
          reservationStatus: 'AWAITING_PAYMENT',
          holdExpiresAt: new Date(Date.now() + 3600000)
        };
      }
      return null;
    },
    async confirmReservationAndPayment(params) {
      confirmedReservations.push(params.reservationId);
      return { action: 'CONFIRMED' as const };
    }
  };
}

function createTestApp(repo: WebhookHandlerRepository) {
  const app = express();
  app.use('/api/v1/webhooks/payment-provider', express.raw({ type: 'application/json' }));
  app.use('/api/v1/webhooks/payment-provider', createPaymentWebhookRouter(repo));
  return app;
}

function makeWebhookRequest(payload: object, secret: string, timestamp = Math.floor(Date.now() / 1000)) {
  const rawString = JSON.stringify(payload);
  const hmac = computeStripeHmac(rawString, timestamp, secret);
  const signature = 't=' + timestamp + ',v1=' + hmac;
  return { raw: rawString, signature };
}

test('POST /api/v1/webhooks/payment-provider rejects request without stripe-signature header', async () => {
  const repo = createMockRepo();
  const app = createTestApp(repo);

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ id: 'evt_1', type: 'ping' }));

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'BAD_SIGNATURE');
});

test('POST /api/v1/webhooks/payment-provider rejects invalid signature', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = createTestApp(repo);

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', 't=123456,v1=bad_hex_signature')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ id: 'evt_1', type: 'ping' }));

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'BAD_SIGNATURE');
});

test('POST /api/v1/webhooks/payment-provider rejects timestamp older than 300s', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = createTestApp(repo);

  const oldTime = Math.floor(Date.now() / 1000) - 400;
  const { raw, signature } = makeWebhookRequest({ id: 'evt_old', type: 'ping' }, TEST_SECRET, oldTime);

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .set('Content-Type', 'application/json')
    .send(raw);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'BAD_SIGNATURE');
});

test('valid checkout.session.completed event confirms reservation atomically', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = createTestApp(repo);

  const payload = {
    id: 'evt_checkout_success_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_valid_123',
        payment_status: 'paid',
        amount_total: 50000,
        currency: 'usd',
        payment_intent: 'pi_test_intent_999'
      }
    }
  };

  const { raw, signature } = makeWebhookRequest(payload, TEST_SECRET);

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .set('Content-Type', 'application/json')
    .send(raw);

  assert.equal(res.status, 200);
  assert.equal(res.body.action, 'CONFIRMED');
  assert.equal(res.body.reservationId, 'res-uuid-1');
  assert.equal(repo.confirmedReservations.includes('res-uuid-1'), true);
});

test('session with payment_status !== paid does not confirm reservation', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = createTestApp(repo);

  const payload = {
    id: 'evt_unpaid_test',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_valid_123',
        payment_status: 'unpaid',
        amount_total: 50000,
        currency: 'usd'
      }
    }
  };

  const { raw, signature } = makeWebhookRequest(payload, TEST_SECRET);

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .set('Content-Type', 'application/json')
    .send(raw);

  assert.equal(res.status, 200);
  assert.equal(res.body.action, 'PAYMENT_EXCEPTION_UNCONFIRMED');
  assert.equal(repo.confirmedReservations.length, 0);
});

test('session with insufficient amount creates payment exception', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = createTestApp(repo);

  const payload = {
    id: 'evt_short_amount_test',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_valid_123',
        payment_status: 'paid',
        amount_total: 20000,
        currency: 'usd'
      }
    }
  };

  const { raw, signature } = makeWebhookRequest(payload, TEST_SECRET);

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .set('Content-Type', 'application/json')
    .send(raw);

  assert.equal(res.status, 200);
  assert.equal(res.body.action, 'PAYMENT_EXCEPTION_UNCONFIRMED');
  assert.equal(repo.confirmedReservations.length, 0);
});

test('replaying identical webhook event returns 200 DUPLICATE without re-executing confirmation', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = createTestApp(repo);

  const payload = {
    id: 'evt_duplicate_test',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_valid_123',
        payment_status: 'paid',
        amount_total: 50000,
        currency: 'usd'
      }
    }
  };

  const { raw, signature } = makeWebhookRequest(payload, TEST_SECRET);

  const res1 = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .set('Content-Type', 'application/json')
    .send(raw);
  assert.equal(res1.status, 200);
  assert.equal(res1.body.action, 'CONFIRMED');

  const res2 = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .set('Content-Type', 'application/json')
    .send(raw);
  assert.equal(res2.status, 200);
  assert.equal(res2.body.action, 'DUPLICATE');
  assert.equal(repo.confirmedReservations.length, 1);
});

test('unknown checkout session records event and returns IGNORED without confirming', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = createTestApp(repo);

  const payload = {
    id: 'evt_unknown_sess',
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_unknown_session_xyz' } }
  };

  const { raw, signature } = makeWebhookRequest(payload, TEST_SECRET);

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .set('Content-Type', 'application/json')
    .send(raw);

  assert.equal(res.status, 200);
  assert.equal(res.body.action, 'IGNORED');
  assert.equal(repo.confirmedReservations.length, 0);
});
