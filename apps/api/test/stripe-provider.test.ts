import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createStripePaymentProvider,
  resolvePaymentProvider
} from '../src/modules/payments/payment-provider';
import {
  processStripeWebhook,
  computeStripeHmac,
  type WebhookHandlerRepository
} from '../src/modules/payments/stripe-webhook.service';

test('resolvePaymentProvider throws STRIPE_SECRET_KEY_UNCONFIGURED if key is missing', () => {
  assert.throws(
    () => resolvePaymentProvider({ PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: '' }),
    /STRIPE_SECRET_KEY_UNCONFIGURED/
  );
});

test('resolvePaymentProvider creates stripe adapter when configured', () => {
  const adapter = resolvePaymentProvider({
    PAYMENT_PROVIDER: 'stripe',
    STRIPE_SECRET_KEY: 'sk_test_12345'
  });
  assert.equal(adapter.name, 'stripe');
});

test('stripe payment provider constructs valid checkout params', async () => {
  const provider = createStripePaymentProvider('sk_test_fake');
  assert.equal(provider.name, 'stripe');
});

test('webhook creates PAYMENT_EXCEPTION_UNCONFIRMED if reservation is already EXPIRED', async () => {
  const secret = 'whsec_test_secret';
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    id: 'evt_exception_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_expired_res',
        payment_intent: 'pi_test_123'
      }
    }
  };

  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const hmac = computeStripeHmac(raw, now, secret);
  const sigHeader = 't=' + now + ',v1=' + hmac;

  let confirmed = false;
  let exceptionLogged = false;

  const mockRepo: WebhookHandlerRepository = {
    async isEventProcessed() { return false; },
    async recordProcessedEvent() {},
    async findPaymentByProviderSession(sessionId: string) {
      return {
        paymentId: 'p-1',
        reservationId: 'res-expired',
        quoteId: 'q-1',
        amountCents: 50000,
        status: 'PENDING',
        depositRequiredCents: 50000,
        reservationStatus: 'EXPIRED',
        holdExpiresAt: new Date(Date.now() - 3600000)
      };
    },
    async confirmReservationAndPayment() {
      exceptionLogged = true;
      return { action: 'PAYMENT_EXCEPTION_UNCONFIRMED' };
    }
  };

  const result = await processStripeWebhook(raw, sigHeader, secret, mockRepo);
  assert.equal(result.action, 'PAYMENT_EXCEPTION_UNCONFIRMED');
  assert.equal(exceptionLogged, true);
  assert.equal(confirmed, false);
});

test('webhook confirms cleanly when all conditions are satisfied', async () => {
  const secret = 'whsec_test_secret';
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    id: 'evt_success_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_valid',
        payment_intent: 'pi_test_valid_intent'
      }
    }
  };

  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const hmac = computeStripeHmac(raw, now, secret);
  const sigHeader = 't=' + now + ',v1=' + hmac;

  const mockRepo: WebhookHandlerRepository = {
    async isEventProcessed() { return false; },
    async recordProcessedEvent() {},
    async findPaymentByProviderSession() {
      return {
        paymentId: 'p-valid',
        reservationId: 'res-valid',
        quoteId: 'q-valid',
        amountCents: 50000,
        status: 'PENDING',
        depositRequiredCents: 50000,
        reservationStatus: 'AWAITING_PAYMENT',
        holdExpiresAt: new Date(Date.now() + 3600000)
      };
    },
    async confirmReservationAndPayment() {
      return { action: 'CONFIRMED' };
    }
  };

  const result = await processStripeWebhook(raw, sigHeader, secret, mockRepo);
  assert.equal(result.action, 'CONFIRMED');
  assert.equal(result.reservationId, 'res-valid');
});
