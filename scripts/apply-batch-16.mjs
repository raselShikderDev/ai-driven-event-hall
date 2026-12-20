#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknown = args.filter((a) => !['--dry-run', '--force'].includes(a));
if (unknown.length > 0) {
  console.error('Unknown arguments: ' + unknown.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
const appTsPath = path.join(root, 'apps', 'api', 'src', 'app.ts');
if (!fs.existsSync(appTsPath)) {
  console.error('Run this script from the EventHall project root.');
  process.exit(1);
}

function resolveSafe(rel) {
  const parts = rel.split(/[\\/]+/);
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error('Ambiguous path: ' + rel);
  }
  const target = path.resolve(root, ...parts);
  const relativeFromRoot = path.relative(root, target);
  if (relativeFromRoot.startsWith('..') || path.isAbsolute(relativeFromRoot)) {
    throw new Error('Target escapes project root: ' + rel);
  }
  return target;
}

function backupName(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let cand = target + '.bak-' + stamp;
  let idx = 1;
  while (fs.existsSync(cand)) cand = target + '.bak-' + stamp + '-' + idx++;
  return cand;
}

const newFiles = new Map([
  [
    'packages/shared-types/src/webhooks.ts',
    `import { z } from 'zod';

export const StripeWebhookPayloadSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  data: z.object({
    object: z.record(z.unknown())
  })
}).passthrough();

export const WebhookProcessingResultSchema = z.object({
  received: z.literal(true),
  eventId: z.string(),
  eventType: z.string(),
  action: z.enum(['CONFIRMED', 'IGNORED', 'DUPLICATE', 'PAYMENT_FAILED']),
  reservationId: z.string().uuid().nullable().optional()
}).strict();

export type StripeWebhookPayload = z.infer<typeof StripeWebhookPayloadSchema>;
export type WebhookProcessingResult = z.infer<typeof WebhookProcessingResultSchema>;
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
    amountCents: number;
    status: string;
    depositRequiredCents: number;
    reservationStatus: string;
  } | null>;
  confirmReservationAndPayment(params: {
    paymentId: string;
    reservationId: string;
    amountCents: number;
    eventId: string;
    providerPaymentIntentId?: string | null;
  }): Promise<void>;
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
          select: { id: true, depositRequiredCents: true, status: true }
        }
      }
    });
    if (!payment) return null;
    return {
      paymentId: payment.id,
      reservationId: payment.reservation.id,
      amountCents: payment.amountCents,
      status: payment.status,
      depositRequiredCents: payment.reservation.depositRequiredCents,
      reservationStatus: payment.reservation.status
    };
  },

  async confirmReservationAndPayment(params) {
    await (prisma as any).$transaction(async (tx: any) => {
      // 1. Mark payment as SUCCEEDED
      await tx.payment.update({
        where: { id: params.paymentId },
        data: {
          status: 'SUCCEEDED',
          providerPaymentIntentId: params.providerPaymentIntentId || null
        }
      });

      // 2. Mark reservation as CONFIRMED and credit deposit
      await tx.reservation.update({
        where: { id: params.reservationId },
        data: {
          status: 'CONFIRMED',
          depositPaidCents: { increment: params.amountCents },
          balanceDueCents: { decrement: params.amountCents }
        }
      });

      // 3. Mark allocations as confirmed active
      await tx.allocation.updateMany({
        where: { reservationId: params.reservationId },
        data: { isActive: true }
      });

      // 4. Record immutable audit log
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

  // Replay protection: if already processed, return 200 without duplicate execution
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

    // Authoritative confirmation gate
    if (paymentInfo.status !== 'SUCCEEDED') {
      await repo.confirmReservationAndPayment({
        paymentId: paymentInfo.paymentId,
        reservationId: paymentInfo.reservationId,
        amountCents: paymentInfo.amountCents,
        eventId,
        providerPaymentIntentId: paymentIntentId
      });
    }

    await repo.recordProcessedEvent(eventId, eventType, event);

    return {
      received: true,
      eventId,
      eventType,
      action: 'CONFIRMED',
      reservationId: paymentInfo.reservationId
    };
  }

  // Other unhandled Stripe events (e.g. payment_intent.created)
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
    'apps/api/src/modules/payments/webhook.routes.ts',
    `import { Router, type Request, type Response } from 'express';
import {
  processStripeWebhook,
  prismaWebhookRepository,
  type WebhookHandlerRepository
} from './stripe-webhook.service';

export function createPaymentWebhookRouter(repo: WebhookHandlerRepository = prismaWebhookRepository): Router {
  const router = Router();

  router.post('/', async (req: Request, res: Response) => {
    try {
      const sigHeader = req.header('stripe-signature');
      const secret = process.env.STRIPE_WEBHOOK_SECRET || '';

      // The body must be raw Buffer captured by express.raw()
      const rawBody = req.body;
      if (!rawBody || (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string')) {
        res.status(400).json({ error: { code: 'MISSING_RAW_BODY', message: 'Webhook endpoint requires raw body payload.' } });
        return;
      }

      const result = await processStripeWebhook(rawBody, sigHeader, secret, repo);
      res.status(200).json(result);
    } catch (err: any) {
      if (err.message === 'MISSING_SIGNATURE' || err.message === 'INVALID_SIGNATURE' || err.message === 'SIGNATURE_TIMESTAMP_OUT_OF_TOLERANCE') {
        res.status(400).json({ error: { code: 'BAD_SIGNATURE', message: err.message } });
        return;
      }
      if (err.message === 'WEBHOOK_SECRET_UNCONFIGURED') {
        res.status(503).json({ error: { code: 'WEBHOOK_UNCONFIGURED', message: 'Stripe webhook secret is not configured.' } });
        return;
      }
      res.status(500).json({ error: { code: 'WEBHOOK_PROCESSING_ERROR', message: err.message || 'Internal error' } });
    }
  });

  return router;
}

export const paymentWebhookRouter = createPaymentWebhookRouter();
`
  ],
  [
    'apps/api/test/stripe-webhook.test.ts',
    `import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { computeStripeHmac, processStripeWebhook, type WebhookHandlerRepository } from '../src/modules/payments/stripe-webhook.service';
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
          amountCents: 50000,
          status: 'PENDING',
          depositRequiredCents: 50000,
          reservationStatus: 'AWAITING_PAYMENT'
        };
      }
      return null;
    },
    async confirmReservationAndPayment(params) {
      confirmedReservations.push(params.reservationId);
    }
  };
}

function makeWebhookRequest(payload: object, secret: string, timestamp = Math.floor(Date.now() / 1000)) {
  const raw = Buffer.from(JSON.stringify(payload));
  const hmac = computeStripeHmac(raw, timestamp, secret);
  const signature = 't=' + timestamp + ',v1=' + hmac;
  return { raw, signature };
}

test('POST /api/v1/webhooks/payment-provider rejects request without stripe-signature header', async () => {
  const repo = createMockRepo();
  const app = express();
  app.use(express.raw({ type: '*/*' }));
  app.use('/api/v1/webhooks/payment-provider', createPaymentWebhookRouter(repo));

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .send(JSON.stringify({ id: 'evt_1', type: 'ping' }));

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'BAD_SIGNATURE');
});

test('POST /api/v1/webhooks/payment-provider rejects invalid signature', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = express();
  app.use(express.raw({ type: '*/*' }));
  app.use('/api/v1/webhooks/payment-provider', createPaymentWebhookRouter(repo));

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', 't=123456,v1=bad_hex_signature')
    .send(JSON.stringify({ id: 'evt_1', type: 'ping' }));

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'BAD_SIGNATURE');
});

test('POST /api/v1/webhooks/payment-provider rejects timestamp older than 300s', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = express();
  app.use(express.raw({ type: '*/*' }));
  app.use('/api/v1/webhooks/payment-provider', createPaymentWebhookRouter(repo));

  const oldTime = Math.floor(Date.now() / 1000) - 400;
  const { raw, signature } = makeWebhookRequest({ id: 'evt_old', type: 'ping' }, TEST_SECRET, oldTime);

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .send(raw);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'BAD_SIGNATURE');
});

test('valid checkout.session.completed event confirms reservation atomically', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = express();
  app.use(express.raw({ type: '*/*' }));
  app.use('/api/v1/webhooks/payment-provider', createPaymentWebhookRouter(repo));

  const payload = {
    id: 'evt_checkout_success_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_valid_123',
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

test('replaying identical webhook event returns 200 DUPLICATE without re-executing confirmation', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = express();
  app.use(express.raw({ type: '*/*' }));
  app.use('/api/v1/webhooks/payment-provider', createPaymentWebhookRouter(repo));

  const payload = {
    id: 'evt_duplicate_test',
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_valid_123' } }
  };

  const { raw, signature } = makeWebhookRequest(payload, TEST_SECRET);

  // 1st time: CONFIRMED
  const res1 = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .send(raw);
  assert.equal(res1.status, 200);
  assert.equal(res1.body.action, 'CONFIRMED');

  // 2nd time: DUPLICATE
  const res2 = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .send(raw);
  assert.equal(res2.status, 200);
  assert.equal(res2.body.action, 'DUPLICATE');
  // Confirmed exactly once
  assert.equal(repo.confirmedReservations.length, 1);
});

test('unknown checkout session records event and returns IGNORED without confirming', async () => {
  process.env.STRIPE_WEBHOOK_SECRET = TEST_SECRET;
  const repo = createMockRepo();
  const app = express();
  app.use(express.raw({ type: '*/*' }));
  app.use('/api/v1/webhooks/payment-provider', createPaymentWebhookRouter(repo));

  const payload = {
    id: 'evt_unknown_sess',
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_unknown_session_xyz' } }
  };

  const { raw, signature } = makeWebhookRequest(payload, TEST_SECRET);

  const res = await request(app)
    .post('/api/v1/webhooks/payment-provider')
    .set('stripe-signature', signature)
    .send(raw);

  assert.equal(res.status, 200);
  assert.equal(res.body.action, 'IGNORED');
  assert.equal(repo.confirmedReservations.length, 0);
});
`
  ]
]);

function patchIndex(text) {
  if (text.includes("from './webhooks'") || text.includes('from "./webhooks"')) return text;
  return text.trimEnd() + '\nexport * from \'./webhooks\';\n';
}

function patchApp(text) {
  let next = text;
  if (!next.includes("import { paymentWebhookRouter }")) {
    const importMarker = "import { portalPaymentsRouter } from './modules/payments/payments.routes';";
    if (!next.includes(importMarker)) {
      throw new Error('portalPaymentsRouter import marker not found in apps/api/src/app.ts');
    }
    next = next.replace(
      importMarker,
      importMarker + "\nimport { paymentWebhookRouter } from './modules/payments/webhook.routes';"
    );
  }

  // Raw body parser for webhook must be mounted before express.json()
  if (!next.includes("app.use('/api/v1/webhooks/payment-provider', express.raw")) {
    const jsonMarker = "app.use(express.json({ limit: '1mb' }));";
    if (!next.includes(jsonMarker)) {
      throw new Error('express.json() marker not found in apps/api/src/app.ts');
    }
    next = next.replace(
      jsonMarker,
      "app.use('/api/v1/webhooks/payment-provider', express.raw({ type: 'application/json' }));\napp.use('/api/v1/webhooks/payment-provider', paymentWebhookRouter);\n" + jsonMarker
    );
  }

  return next;
}

function patchPackage(text) {
  const pkg = JSON.parse(text);
  if (!pkg.scripts?.test?.includes('test/stripe-webhook.test.ts')) {
    pkg.scripts.test += ' test/stripe-webhook.test.ts';
  }
  return JSON.stringify(pkg, null, 2) + '\n';
}

function main() {
  const created = [...newFiles.keys()].map((rel) => [rel, resolveSafe(rel)]);
  const patches = [
    ['packages/shared-types/src/index.ts', resolveSafe('packages/shared-types/src/index.ts'), patchIndex],
    ['apps/api/src/app.ts', resolveSafe('apps/api/src/app.ts'), patchApp],
    ['apps/api/package.json', resolveSafe('apps/api/package.json'), patchPackage]
  ];

  console.log(`EventHall Batch 16 targets from ${root}:`);
  for (const [rel, tgt] of created) {
    console.log(`  ${rel} — ${fs.existsSync(tgt) ? 'exists' : 'new'}`);
  }
  for (const [rel] of patches) {
    console.log(`  ${rel} — patch existing`);
  }

  const existingCreated = created.filter(([, tgt]) => fs.existsSync(tgt));
  if (existingCreated.length > 0 && !force) {
    console.error('Existing targets found. Use --force to back up before replacement.');
    process.exit(1);
  }
  if (!force) {
    console.error('This batch patches existing files. Re-run with --force.');
    process.exit(1);
  }

  const backups = [
    ...existingCreated.map(([rel, tgt]) => [rel, tgt, backupName(tgt)]),
    ...patches.map(([rel, tgt]) => [rel, tgt, backupName(tgt)])
  ];

  if (dryRun) {
    console.log('Backups that --force would create:');
    for (const [rel, , bkp] of backups) console.log(`  ${rel} -> ${path.relative(root, bkp)}`);
    console.log('[DRY RUN] No files written.');
    return;
  }

  for (const [rel, tgt, bkp] of backups) {
    fs.copyFileSync(tgt, bkp, fs.constants.COPYFILE_EXCL);
    console.log(`Backup: ${rel} -> ${path.relative(root, bkp)}`);
  }

  for (const [rel, tgt] of created) {
    fs.mkdirSync(path.dirname(tgt), { recursive: true });
    fs.writeFileSync(tgt, newFiles.get(rel), 'utf8');
    console.log(`Wrote: ${rel}`);
  }

  for (const [rel, tgt, fn] of patches) {
    const cur = fs.readFileSync(tgt, 'utf8');
    fs.writeFileSync(tgt, fn(cur), 'utf8');
    console.log(`Patched: ${rel}`);
  }

  console.log('Batch 16 written successfully.');
}

try {
  main();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}