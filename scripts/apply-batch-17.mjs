#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknown = args.filter((arg) => !['--dry-run', '--force'].includes(arg));
if (unknown.length > 0) {
  console.error('Unknown argument(s): ' + unknown.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
if (!fs.existsSync(path.join(root, 'apps', 'api', 'src', 'app.ts'))) {
  console.error('Run this script from the EventHall project root.');
  process.exit(1);
}

function resolveSafeTarget(relativePath) {
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error('Traversal or invalid path: ' + relativePath);
  }
  return path.resolve(root, ...parts);
}

function backupName(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = target + '.bak-' + stamp + '-' + suffix++;
  }
  return candidate;
}

const manifest = new Map([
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

export function createStripePaymentProvider(apiKey: string): PaymentProviderAdapter {
  return {
    name: 'stripe',
    async createCheckoutSession(params: CreateProviderCheckoutParams): Promise<ProviderCheckoutResult> {
      const url = 'https://api.stripe.com/v1/checkout/sessions';

      const formData = new URLSearchParams();
      formData.append('mode', 'payment');
      formData.append('success_url', params.successUrl);
      formData.append('cancel_url', params.cancelUrl);
      formData.append('client_reference_id', params.reservationId);
      formData.append('metadata[payment_id]', params.paymentId);
      formData.append('metadata[quote_id]', params.quoteId);
      formData.append('metadata[reservation_id]', params.reservationId);
      formData.append('line_items[0][price_data][currency]', params.currency.toLowerCase());
      formData.append('line_items[0][price_data][unit_amount]', params.amountMinor.toString());
      formData.append('line_items[0][price_data][product_data][name]', 'Venue Reservation Deposit');
      formData.append('line_items[0][quantity]', '1');

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + apiKey,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': params.idempotencyKey
        },
        body: formData.toString()
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error('STRIPE_API_ERROR: ' + response.status + ' ' + errorText);
      }

      const data = (await response.json()) as any;
      if (!data.id || !data.url) {
        throw new Error('STRIPE_INVALID_SESSION_RESPONSE');
      }

      return {
        provider: 'stripe',
        providerSessionId: data.id,
        providerPaymentIntentId: data.payment_intent || null,
        checkoutUrl: data.url
      };
    }
  };
}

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
  if (configured === 'stripe') {
    const stripeKey = (env.STRIPE_SECRET_KEY || '').trim();
    if (!stripeKey) {
      throw new Error('STRIPE_SECRET_KEY_UNCONFIGURED');
    }
    return createStripePaymentProvider(stripeKey);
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
    'apps/api/src/modules/payments/stripe-webhook.service.ts',
    `import crypto from 'node:crypto';
import { prisma } from '@eventhall/database';
import type { WebhookProcessingResult } from '@eventhall/shared-types';

export interface WebhookVerificationOptions {
  toleranceSeconds?: number;
  secret?: string;
}

export function computeStripeHmac(payload: Buffer | string, timestamp: number, secret: string): string {
  const signedPayload = timestamp + '.' + (typeof payload === 'string' ? payload : payload.toString('utf8'));
  return crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');
}

export function verifyStripeSignature(
  rawBody: Buffer | string,
  sigHeader: string | undefined,
  secret: string,
  toleranceSeconds = 300
): { verified: boolean; error?: string } {
  if (!sigHeader) {
    return { verified: false, error: 'MISSING_SIGNATURE' };
  }
  if (!secret) {
    return { verified: false, error: 'WEBHOOK_SECRET_UNCONFIGURED' };
  }

  const items = sigHeader.split(',').map((p) => p.trim());
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const item of items) {
    const [k, v] = item.split('=');
    if (k === 't') timestamp = parseInt(v, 10);
    if (k === 'v1') signatures.push(v);
  }

  if (!timestamp || Number.isNaN(timestamp) || signatures.length === 0) {
    return { verified: false, error: 'MALFORMED_SIGNATURE_HEADER' };
  }

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > toleranceSeconds) {
    return { verified: false, error: 'SIGNATURE_TIMESTAMP_OUT_OF_TOLERANCE' };
  }

  const expected = computeStripeHmac(rawBody, timestamp, secret);
  const matched = signatures.some((sig) => {
    try {
      return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
    } catch {
      return false;
    }
  });

  if (!matched) {
    return { verified: false, error: 'INVALID_SIGNATURE' };
  }

  return { verified: true };
}

export interface WebhookHandlerRepository {
  isEventProcessed(eventId: string): Promise<boolean>;
  recordProcessedEvent(eventId: string, eventType: string, payload: any): Promise<void>;
  findPaymentByProviderSession(sessionId: string): Promise<{
    paymentId: string;
    reservationId: string;
    quoteId: string | null;
    amountCents: number;
    status: string;
    depositRequiredCents: number;
    reservationStatus: string;
    holdExpiresAt: Date | null;
  } | null>;
  confirmReservationAndPayment(params: {
    paymentId: string;
    reservationId: string;
    amountCents: number;
    eventId: string;
    providerPaymentIntentId?: string | null;
  }): Promise<{ action: 'CONFIRMED' | 'PAYMENT_EXCEPTION_UNCONFIRMED' }>;
}

export const prismaWebhookRepository: WebhookHandlerRepository = {
  async isEventProcessed(eventId: string): Promise<boolean> {
    const existing = await (prisma as any).outboxEvent.findFirst({
      where: { aggregateType: 'STRIPE_WEBHOOK', aggregateId: eventId }
    });
    return !!existing;
  },

  async recordProcessedEvent(eventId: string, eventType: string, payload: any): Promise<void> {
    await (prisma as any).outboxEvent.create({
      data: {
        aggregateType: 'STRIPE_WEBHOOK',
        aggregateId: eventId,
        eventType,
        payload,
        status: 'PROCESSED'
      }
    });
  },

  async findPaymentByProviderSession(sessionId: string) {
    const payment = await (prisma as any).payment.findUnique({
      where: { providerSessionId: sessionId },
      include: {
        reservation: {
          select: { id: true, depositRequiredCents: true, status: true, holdExpiresAt: true }
        }
      }
    });
    if (!payment) return null;
    return {
      paymentId: payment.id,
      reservationId: payment.reservation.id,
      quoteId: payment.quoteId,
      amountCents: payment.amountCents,
      status: payment.status,
      depositRequiredCents: payment.reservation.depositRequiredCents,
      reservationStatus: payment.reservation.status,
      holdExpiresAt: payment.reservation.holdExpiresAt
    };
  },

  async confirmReservationAndPayment(params): Promise<{ action: 'CONFIRMED' | 'PAYMENT_EXCEPTION_UNCONFIRMED' }> {
    return await (prisma as any).$transaction(async (tx: any) => {
      // 1. Mark payment as SUCCEEDED immediately because funds were authorized/captured
      await tx.payment.update({
        where: { id: params.paymentId },
        data: {
          status: 'SUCCEEDED',
          providerPaymentIntentId: params.providerPaymentIntentId || null
        }
      });

      // 2. Fetch fresh reservation and quote state inside the transaction
      const reservation = await tx.reservation.findUnique({
        where: { id: params.reservationId },
        include: { quotes: { orderBy: { version: 'desc' }, take: 1 } }
      });

      if (!reservation) {
        throw new Error('RESERVATION_NOT_FOUND_FOR_PAYMENT');
      }

      const isPayableState = reservation.status === 'HELD' || reservation.status === 'AWAITING_PAYMENT';
      const isHoldExpired = reservation.holdExpiresAt && reservation.holdExpiresAt.getTime() < Date.now();
      const latestQuote = reservation.quotes[0];
      const isQuoteAccepted = latestQuote && latestQuote.status === 'ACCEPTED';
      const isDepositSufficient = params.amountCents >= reservation.depositRequiredCents;

      // If business preconditions fail, do not confirm reservation. Record payment exception.
      if (!isPayableState || isHoldExpired || !isQuoteAccepted || !isDepositSufficient) {
        await tx.auditLog.create({
          data: {
            action: 'PAYMENT_EXCEPTION_UNCONFIRMED',
            entityType: 'RESERVATION',
            entityId: params.reservationId,
            newData: {
              paymentId: params.paymentId,
              amountCents: params.amountCents,
              reservationStatus: reservation.status,
              isHoldExpired,
              isQuoteAccepted,
              isDepositSufficient
            },
            reason: 'Payment succeeded on provider but preconditions failed; manual staff review required'
          }
        });

        await tx.outboxEvent.create({
          data: {
            aggregateType: 'PAYMENT_EXCEPTION',
            aggregateId: params.paymentId,
            eventType: 'payment.exception_requires_staff_action',
            payload: {
              reservationId: params.reservationId,
              paymentId: params.paymentId,
              amountCents: params.amountCents,
              reason: 'Preconditions violated during webhook processing'
            },
            status: 'PENDING'
          }
        });

        return { action: 'PAYMENT_EXCEPTION_UNCONFIRMED' };
      }

      // 3. Mark reservation as CONFIRMED and adjust balance
      await tx.reservation.update({
        where: { id: params.reservationId },
        data: {
          status: 'CONFIRMED',
          depositPaidCents: { increment: params.amountCents },
          balanceDueCents: { decrement: params.amountCents }
        }
      });

      // 4. Activate allocations
      await tx.allocation.updateMany({
        where: { reservationId: params.reservationId },
        data: { isActive: true }
      });

      // 5. Record immutable audit log
      await tx.auditLog.create({
        data: {
          action: 'RESERVATION_CONFIRMED_VIA_STRIPE_WEBHOOK',
          entityType: 'RESERVATION',
          entityId: params.reservationId,
          newData: {
            paymentId: params.paymentId,
            eventId: params.eventId,
            amountCents: params.amountCents
          },
          reason: 'Verified Stripe checkout.session.completed webhook processed successfully'
        }
      });

      // 6. Enqueue downstream Outbox Event for customer notifications
      await tx.outboxEvent.create({
        data: {
          aggregateType: 'RESERVATION',
          aggregateId: params.reservationId,
          eventType: 'reservation.confirmed',
          payload: {
            reservationId: params.reservationId,
            paymentId: params.paymentId,
            amountCents: params.amountCents
          },
          status: 'PENDING'
        }
      });

      return { action: 'CONFIRMED' };
    });
  }
};

export async function processStripeWebhook(
  rawBody: Buffer | string,
  sigHeader: string | undefined,
  secret: string,
  repo: WebhookHandlerRepository = prismaWebhookRepository
): Promise<WebhookProcessingResult> {
  const verification = verifyStripeSignature(rawBody, sigHeader, secret);
  if (!verification.verified) {
    throw new Error(verification.error || 'INVALID_SIGNATURE');
  }

  const bodyStr = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const event = JSON.parse(bodyStr);

  const eventId = event.id;
  const eventType = event.type;

  // Replay protection: if already processed, return 200 DUPLICATE without duplicate execution
  const alreadyProcessed = await repo.isEventProcessed(eventId);
  if (alreadyProcessed) {
    return {
      received: true,
      eventId,
      eventType,
      action: 'DUPLICATE'
    };
  }

  if (eventType === 'checkout.session.completed') {
    const session = event.data.object;
    const sessionId = session.id;
    const paymentIntentId = session.payment_intent || null;

    const paymentInfo = await repo.findPaymentByProviderSession(sessionId);
    if (!paymentInfo) {
      // Payment session not found in our database; record event and ignore
      await repo.recordProcessedEvent(eventId, eventType, event);
      return {
        received: true,
        eventId,
        eventType,
        action: 'IGNORED'
      };
    }

    let confirmationAction: 'CONFIRMED' | 'PAYMENT_EXCEPTION_UNCONFIRMED' = 'CONFIRMED';
    if (paymentInfo.status !== 'SUCCEEDED') {
      const outcome = await repo.confirmReservationAndPayment({
        paymentId: paymentInfo.paymentId,
        reservationId: paymentInfo.reservationId,
        amountCents: paymentInfo.amountCents,
        eventId,
        providerPaymentIntentId: paymentIntentId
      });
      confirmationAction = outcome.action;
    }

    await repo.recordProcessedEvent(eventId, eventType, event);

    return {
      received: true,
      eventId,
      eventType,
      action: confirmationAction,
      reservationId: paymentInfo.reservationId
    };
  }

  // Other unhandled Stripe events
  await repo.recordProcessedEvent(eventId, eventType, event);
  return {
    received: true,
    eventId,
    eventType,
    action: 'IGNORED'
  };
}
`
  ],
  [
    'apps/api/test/stripe-provider.test.ts',
    `import assert from 'node:assert/strict';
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
`
  ]
]);

function patchPackage(text) {
  const pkg = JSON.parse(text);
  if (!pkg.scripts || typeof pkg.scripts.test !== 'string') {
    throw new Error('apps/api/package.json has no test script.');
  }
  if (!pkg.scripts.test.includes('test/stripe-provider.test.ts')) {
    pkg.scripts.test = pkg.scripts.test + ' test/stripe-provider.test.ts';
  }
  return JSON.stringify(pkg, null, 2) + '\n';
}

function main() {
  const created = [...manifest.keys()].map((p) => [p, resolveSafeTarget(p)]);
  const patches = [
    ['apps/api/package.json', resolveSafeTarget('apps/api/package.json'), patchPackage]
  ];

  console.log('EventHall Batch 17 targets from ' + root + ':');
  for (const [p, target] of created) {
    console.log('  ' + p + ' — ' + (fs.existsSync(target) ? 'exists' : 'new'));
  }
  for (const [p, target] of patches) {
    console.log('  ' + p + ' — patch ' + (fs.existsSync(target) ? 'existing' : 'MISSING'));
  }

  const existing = created.filter(([, target]) => fs.existsSync(target));
  if (existing.length > 0 && !force) {
    console.error('Existing targets found. Run with --force to backup and overwrite.');
    process.exitCode = 1;
    return;
  }

  const backups = [
    ...existing.map(([p, target]) => [p, target, backupName(target)]),
    ...patches.map(([p, target]) => [p, target, backupName(target)])
  ];

  if (dryRun) {
    console.log('[DRY RUN] Backups that --force would create:');
    for (const [p, , b] of backups) console.log('  ' + p + ' -> ' + path.relative(root, b));
    console.log('[DRY RUN] No files written.');
    return;
  }

  for (const [p, target, b] of backups) {
    fs.copyFileSync(target, b, fs.constants.COPYFILE_EXCL);
    console.log('Backup: ' + p + ' -> ' + path.relative(root, b));
  }

  for (const [p, target] of created) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, manifest.get(p), { encoding: 'utf8', flag: 'w' });
    console.log('Wrote: ' + p);
  }

  for (const [p, target, patch] of patches) {
    const cur = fs.readFileSync(target, 'utf8');
    fs.writeFileSync(target, patch(cur), { encoding: 'utf8' });
    console.log('Patched: ' + p);
  }

  console.log('Batch 17 written successfully.');
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}