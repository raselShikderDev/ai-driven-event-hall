#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknownArgs = args.filter((arg) => !['--dry-run', '--force'].includes(arg));
if (unknownArgs.length > 0) {
  console.error('Unknown argument(s): ' + unknownArgs.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
if (!fs.existsSync(path.join(root, 'apps', 'api', 'src', 'app.ts'))) {
  console.error('Run this script from the EventHall project root.');
  process.exit(1);
}

function insideRoot(target) {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function resolveSafe(rel) {
  const parts = rel.split(/[\\/]+/);
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error('Invalid path: ' + rel);
  }
  const resolved = path.resolve(root, ...parts);
  if (!insideRoot(resolved)) {
    throw new Error('Path escapes root: ' + rel);
  }
  return resolved;
}

function backupPath(filePath) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = filePath + '.bak-' + stamp;
  let i = 1;
  while (fs.existsSync(candidate)) {
    candidate = filePath + '.bak-' + stamp + '-' + i++;
  }
  return candidate;
}

function patchSchema(text) {
  if (text.includes('@@unique([aggregateType, aggregateId])')) {
    return text;
  }
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const indexPattern = /@@index\(\[status,\s*createdAt\]\)/;
  if (!indexPattern.test(text)) {
    throw new Error('Could not find @@index([status, createdAt]) in schema.prisma OutboxEvent model');
  }
  return text.replace(
    indexPattern,
    '@@unique([aggregateType, aggregateId])' + nl + '  @@index([status, createdAt])'
  );
}

const fileMap = new Map();

// 1. Migration for outbox event idempotency
fileMap.set(
  'packages/database/prisma/migrations/3_webhook_event_idempotency/migration.sql',
  `-- Create unique constraint for outbox_events (aggregate_type, aggregate_id) for atomic webhook deduplication
CREATE UNIQUE INDEX IF NOT EXISTS "outbox_events_aggregate_type_aggregate_id_key"
ON "outbox_events"("aggregate_type", "aggregate_id");
`
);

// 2. Updated stripe-webhook.service.ts
fileMap.set(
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
  claimEvent?(eventId: string, eventType: string, payload: any): Promise<'CLAIMED' | 'ALREADY_PROCESSED'>;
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
  async claimEvent(eventId: string, eventType: string, payload: any): Promise<'CLAIMED' | 'ALREADY_PROCESSED'> {
    try {
      await (prisma as any).outboxEvent.create({
        data: {
          aggregateType: 'STRIPE_WEBHOOK',
          aggregateId: eventId,
          eventType,
          payload,
          status: 'PROCESSED'
        }
      });
      return 'CLAIMED';
    } catch (err: any) {
      if (err.code === 'P2002' || err.message?.includes('unique') || err.message?.includes('duplicate')) {
        return 'ALREADY_PROCESSED';
      }
      throw err;
    }
  },

  async isEventProcessed(eventId: string): Promise<boolean> {
    const existing = await (prisma as any).outboxEvent.findFirst({
      where: { aggregateType: 'STRIPE_WEBHOOK', aggregateId: eventId }
    });
    return !!existing;
  },

  async recordProcessedEvent(eventId: string, eventType: string, payload: any): Promise<void> {
    try {
      await (prisma as any).outboxEvent.create({
        data: {
          aggregateType: 'STRIPE_WEBHOOK',
          aggregateId: eventId,
          eventType,
          payload,
          status: 'PROCESSED'
        }
      });
    } catch (err: any) {
      if (err.code === 'P2002') return;
      throw err;
    }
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
    try {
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

          return { action: 'PAYMENT_EXCEPTION_UNCONFIRMED' as const };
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

        // 4. Activate allocations with database exclusion conflict protection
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

        return { action: 'CONFIRMED' as const };
      });
    } catch (err: any) {
      if (err.code === 'P2002' || err.code === 'P2034' || err.message?.includes('exclusion') || err.message?.includes('overlap')) {
        await (prisma as any).$transaction([
          (prisma as any).payment.update({
            where: { id: params.paymentId },
            data: { status: 'SUCCEEDED', providerPaymentIntentId: params.providerPaymentIntentId || null }
          }),
          (prisma as any).auditLog.create({
            data: {
              action: 'PAYMENT_EXCEPTION_UNCONFIRMED',
              entityType: 'RESERVATION',
              entityId: params.reservationId,
              newData: { error: err.message, paymentId: params.paymentId },
              reason: 'Allocation GiST exclusion conflict detected during confirmation; double-booking prevented'
            }
          }),
          (prisma as any).outboxEvent.create({
            data: {
              aggregateType: 'PAYMENT_EXCEPTION',
              aggregateId: params.paymentId,
              eventType: 'payment.exception_requires_staff_action',
              payload: {
                reservationId: params.reservationId,
                paymentId: params.paymentId,
                amountCents: params.amountCents,
                reason: 'GiST exclusion conflict'
              },
              status: 'PENDING'
            }
          })
        ]);
        return { action: 'PAYMENT_EXCEPTION_UNCONFIRMED' as const };
      }
      throw err;
    }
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
  if (typeof repo.claimEvent === 'function') {
    const claim = await repo.claimEvent(eventId, eventType, event);
    if (claim === 'ALREADY_PROCESSED') {
      return {
        received: true,
        eventId,
        eventType,
        action: 'DUPLICATE'
      };
    }
  } else {
    const alreadyProcessed = await repo.isEventProcessed(eventId);
    if (alreadyProcessed) {
      return {
        received: true,
        eventId,
        eventType,
        action: 'DUPLICATE'
      };
    }
  }

  if (eventType === 'checkout.session.completed') {
    const session = event.data.object;
    const sessionId = session.id;
    const paymentIntentId = session.payment_intent || null;
    const paymentStatus = session.payment_status;
    const amountTotal = session.amount_total;

    const paymentInfo = await repo.findPaymentByProviderSession(sessionId);
    if (!paymentInfo) {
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
      // Validate payment_status is 'paid' and amount matches deposit
      if (paymentStatus && paymentStatus !== 'paid') {
        confirmationAction = 'PAYMENT_EXCEPTION_UNCONFIRMED';
      } else if (typeof amountTotal === 'number' && amountTotal < paymentInfo.depositRequiredCents) {
        confirmationAction = 'PAYMENT_EXCEPTION_UNCONFIRMED';
      } else {
        const outcome = await repo.confirmReservationAndPayment({
          paymentId: paymentInfo.paymentId,
          reservationId: paymentInfo.reservationId,
          amountCents: typeof amountTotal === 'number' ? amountTotal : paymentInfo.amountCents,
          eventId,
          providerPaymentIntentId: paymentIntentId
        });
        confirmationAction = outcome?.action || 'CONFIRMED';
      }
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
);

// 3. Updated stripe-webhook.test.ts
fileMap.set(
  'apps/api/test/stripe-webhook.test.ts',
  `import assert from 'node:assert/strict';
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
`
);

function main() {
  const schemaPath = resolveSafe('packages/database/prisma/schema.prisma');
  if (!fs.existsSync(schemaPath)) {
    console.error('schema.prisma not found at ' + schemaPath);
    process.exit(1);
  }

  const targets = [...fileMap.keys()].map((rel) => [rel, resolveSafe(rel)]);
  targets.push(['packages/database/prisma/schema.prisma', schemaPath]);

  console.log('EventHall Batch 19 targets from ' + root + ':');
  for (const [rel, target] of targets) {
    const isPatch = rel.endsWith('schema.prisma');
    console.log('  ' + rel + ' — ' + (fs.existsSync(target) ? (isPatch ? 'patch existing' : 'exists') : 'new'));
  }

  const existingFiles = targets.filter(([, target]) => fs.existsSync(target));
  if (existingFiles.length > 0 && !force) {
    console.error('Existing files found. Re-run with --force to create timestamped backups.');
    process.exit(1);
  }

  const backups = existingFiles.map(([rel, target]) => [rel, target, backupPath(target)]);

  if (dryRun) {
    console.log('[DRY RUN] Backups that --force would create:');
    for (const [rel, , bkp] of backups) {
      console.log('  ' + rel + ' -> ' + path.relative(root, bkp));
    }
    console.log('[DRY RUN] No files written.');
    return;
  }

  for (const [rel, target, bkp] of backups) {
    fs.copyFileSync(target, bkp);
    console.log('Backup: ' + rel + ' -> ' + path.relative(root, bkp));
  }

  // 1. Write discrete files
  for (const [rel, content] of fileMap.entries()) {
    const dest = resolveSafe(rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, 'utf8');
    console.log('Wrote: ' + rel);
  }

  // 2. Patch schema.prisma
  const schemaCurrent = fs.readFileSync(schemaPath, 'utf8');
  const schemaPatched = patchSchema(schemaCurrent);
  fs.writeFileSync(schemaPath, schemaPatched, 'utf8');
  console.log('Patched: packages/database/prisma/schema.prisma');

  console.log('Batch 19 written successfully.');
}

try {
  main();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}