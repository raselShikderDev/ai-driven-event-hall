#!/usr/bin/env node
// Save as scripts/apply-batch-25.mjs; run from the EventHall project root.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--dry-run' && arg !== '--force');
if (unknown.length) {
  console.error('Unknown option(s): ' + unknown.join(', '));
  process.exit(2);
}
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const root = fs.realpathSync(process.cwd());

const newFiles = new Map([
  ['packages/shared-types/src/finance.ts', String.raw`import { z } from 'zod';

export const FinancePaymentStatusSchema = z.enum([
  'PENDING', 'SUCCEEDED', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED'
]);

export const FinanceReservationStatusSchema = z.enum([
  'HELD', 'AWAITING_PAYMENT', 'CONFIRMED', 'CANCELED', 'COMPLETED', 'EXPIRED'
]);

export const FinancePaymentsQuerySchema = z.object({
  status: FinancePaymentStatusSchema.optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().uuid().optional()
}).strict();
export type FinancePaymentsQuery = z.infer<typeof FinancePaymentsQuerySchema>;

export const FinancePaymentSchema = z.object({
  id: z.string().uuid(),
  reservationId: z.string().uuid(),
  reservationReference: z.string().min(1),
  quoteId: z.string().uuid().nullable(),
  provider: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/),
  amountMinor: z.number().int().nonnegative(),
  paymentStatus: FinancePaymentStatusSchema,
  reservationStatus: FinanceReservationStatusSchema,
  createdAt: z.string().datetime()
}).strict();
export type FinancePayment = z.infer<typeof FinancePaymentSchema>;

export const FinancePaymentsResponseSchema = z.object({
  payments: z.array(FinancePaymentSchema),
  nextCursor: z.string().uuid().nullable()
}).strict();
export type FinancePaymentsResponse = z.infer<typeof FinancePaymentsResponseSchema>;
`],
  ['apps/api/src/modules/finance/finance.service.ts', String.raw`import {
  FinancePaymentsQuerySchema,
  FinancePaymentsResponseSchema,
  type FinancePaymentsQuery,
  type FinancePaymentsResponse
} from '@eventhall/shared-types';

export interface FinancePaymentRow {
  id: string;
  reservationId: string;
  reservationReference: string;
  quoteId: string | null;
  provider: string;
  currency: string;
  amountMinor: number;
  paymentStatus: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'PARTIALLY_REFUNDED' | 'REFUNDED';
  reservationStatus: 'HELD' | 'AWAITING_PAYMENT' | 'CONFIRMED' | 'CANCELED' | 'COMPLETED' | 'EXPIRED';
  createdAt: string;
}

export interface FinanceRepository {
  listPayments(query: FinancePaymentsQuery): Promise<{
    payments: FinancePaymentRow[];
    nextCursor: string | null;
  }>;
}

export class InvalidFinanceQueryError extends Error {
  constructor() {
    super('Invalid finance payment filters.');
    this.name = 'InvalidFinanceQueryError';
  }
}

export async function listFinancePayments(
  repository: FinanceRepository,
  rawQuery: unknown
): Promise<FinancePaymentsResponse> {
  const query = FinancePaymentsQuerySchema.safeParse(rawQuery);
  if (!query.success) throw new InvalidFinanceQueryError();
  if (query.data.from && query.data.to &&
      new Date(query.data.from).getTime() >= new Date(query.data.to).getTime()) {
    throw new InvalidFinanceQueryError();
  }
  return FinancePaymentsResponseSchema.parse(await repository.listPayments(query.data));
}
`],
  ['apps/api/src/modules/finance/finance.repository.ts', String.raw`import { prisma } from '@eventhall/database';
import type { FinancePaymentsQuery } from '@eventhall/shared-types';
import type { FinanceRepository, FinancePaymentRow } from './finance.service';

export const prismaFinanceRepository: FinanceRepository = {
  async listPayments(query: FinancePaymentsQuery) {
    const rows = await (prisma as any).payment.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...((query.from || query.to) ? {
          createdAt: {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lt: new Date(query.to) } : {})
          }
        } : {})
      },
      select: {
        id: true,
        reservationId: true,
        quoteId: true,
        amountCents: true,
        currency: true,
        provider: true,
        status: true,
        createdAt: true,
        reservation: { select: { referenceNumber: true, status: true } }
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      take: query.limit + 1
    });
    const hasNext = rows.length > query.limit;
    const page = rows.slice(0, query.limit);
    const payments: FinancePaymentRow[] = page.map((row: any) => ({
      id: row.id,
      reservationId: row.reservationId,
      reservationReference: row.reservation.referenceNumber,
      quoteId: row.quoteId ?? null,
      provider: row.provider,
      currency: (row.currency || 'USD').trim(),
      amountMinor: row.amountCents,
      paymentStatus: row.status,
      reservationStatus: row.reservation.status,
      createdAt: row.createdAt.toISOString()
    }));
    return { payments, nextCursor: hasNext ? page[page.length - 1]!.id : null };
  }
};
`],
  ['apps/api/src/modules/finance/finance.routes.ts', String.raw`import { Router } from 'express';
import { requireAuth, requireRole } from '../auth/auth.middleware';
import { InvalidFinanceQueryError, listFinancePayments, type FinanceRepository } from './finance.service';
import { prismaFinanceRepository } from './finance.repository';

export function createFinanceRouter(repository: FinanceRepository = prismaFinanceRepository): Router {
  const router = Router();
  router.use(requireAuth);
  router.use(requireRole(['SUPER_ADMIN', 'FINANCE']));

  router.get('/payments', async (request, response, next) => {
    try {
      const body = await listFinancePayments(repository, request.query);
      response.setHeader('Cache-Control', 'no-store');
      response.status(200).json(body);
    } catch (error) {
      if (error instanceof InvalidFinanceQueryError) {
        response.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'Check payment status, dates, limit, and cursor.' }
        });
        return;
      }
      next(error);
    }
  });
  return router;
}

export const financeRouter = createFinanceRouter();
`],
  ['apps/api/test/finance-payments.test.ts', String.raw`import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { signToken } from '../src/modules/auth/auth.service';
import { createFinanceRouter } from '../src/modules/finance/finance.routes';
import type { FinanceRepository } from '../src/modules/finance/finance.service';

const ownerToken = signToken({
  sub: 'a0000000-0000-4000-8000-000000000001',
  email: 'owner@example.test', fullName: 'Owner', role: 'SUPER_ADMIN'
});
const financeToken = signToken({
  sub: 'b0000000-0000-4000-8000-000000000002',
  email: 'finance@example.test', fullName: 'Finance', role: 'FINANCE'
});
const managerToken = signToken({
  sub: 'c0000000-0000-4000-8000-000000000003',
  email: 'manager@example.test', fullName: 'Manager', role: 'VENUE_MANAGER'
});

const payment = {
  id: 'd0000000-0000-4000-8000-000000000004',
  reservationId: 'e0000000-0000-4000-8000-000000000005',
  reservationReference: 'EH-TEST-01',
  quoteId: 'f0000000-0000-4000-8000-000000000006',
  provider: 'stripe', currency: 'USD', amountMinor: 15000,
  paymentStatus: 'PENDING' as const,
  reservationStatus: 'AWAITING_PAYMENT' as const,
  createdAt: '2026-01-01T10:00:00.000Z'
};

function makeApp(repository: FinanceRepository) {
  const app = express();
  app.use('/api/v1/operations/finance', createFinanceRouter(repository));
  return app;
}

const repository: FinanceRepository = {
  async listPayments() { return { payments: [payment], nextCursor: null }; }
};

test('finance payments requires authentication', async () => {
  const result = await request(makeApp(repository)).get('/api/v1/operations/finance/payments');
  assert.equal(result.status, 401);
});

test('finance payments forbids non-finance staff', async () => {
  const result = await request(makeApp(repository))
    .get('/api/v1/operations/finance/payments')
    .set('Authorization', 'Bearer ' + managerToken);
  assert.equal(result.status, 403);
});

test('finance staff sees only non-PII payment fields and no-store', async () => {
  const result = await request(makeApp(repository))
    .get('/api/v1/operations/finance/payments')
    .set('Authorization', 'Bearer ' + financeToken);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.equal(result.body.payments[0].amountMinor, 15000);
  assert.equal(JSON.stringify(result.body).includes('email'), false);
  assert.equal(result.body.nextCursor, null);
});

test('owner filters status and passes pagination to repository', async () => {
  let called = false;
  const stub: FinanceRepository = {
    async listPayments(query) {
      called = true;
      assert.equal(query.status, 'PENDING');
      assert.equal(query.limit, 5);
      assert.equal(query.cursor, payment.id);
      return { payments: [], nextCursor: null };
    }
  };
  const result = await request(makeApp(stub))
    .get('/api/v1/operations/finance/payments')
    .query({ status: 'PENDING', limit: '5', cursor: payment.id })
    .set('Authorization', 'Bearer ' + ownerToken);
  assert.equal(result.status, 200);
  assert.equal(called, true);
});

test('invalid date range and unknown query fields fail without querying payments', async () => {
  let calls = 0;
  const stub: FinanceRepository = {
    async listPayments() { calls += 1; return { payments: [], nextCursor: null }; }
  };
  for (const query of [
    { from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' },
    { secret: 'unexpected' }
  ]) {
    const result = await request(makeApp(stub))
      .get('/api/v1/operations/finance/payments')
      .query(query)
      .set('Authorization', 'Bearer ' + financeToken);
    assert.equal(result.status, 400);
    assert.equal(result.body.error.code, 'VALIDATION_ERROR');
  }
  assert.equal(calls, 0);
});
`]
]);

const patchedPaths = [
  'packages/shared-types/src/index.ts',
  'apps/api/src/app.ts',
  'apps/api/package.json',
  'packages/database/prisma/schema.prisma'
];

function resolveSafe(relative) {
  if (!relative || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) {
    throw new Error('Absolute or invalid target path: ' + relative);
  }
  const parts = relative.split(/[\\/]/);
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Unsafe target path: ' + relative);
  }
  const target = path.resolve(root, ...parts);
  const rel = path.relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error('Target escapes project root: ' + relative);
  }
  return target;
}

function expectRegular(target, relative) {
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('Refusing to replace non-regular file or symlink: ' + relative);
  }
}

function endline(text) { return text.includes('\r\n') ? '\r\n' : '\n'; }

function patchIndex(text) {
  if (text.includes("from './finance'") || text.includes('from "./finance"')) {
    return text;
  }
  const nl = endline(text);
  return text.replace(/\s*$/, '') + nl + "export * from './finance';" + nl;
}

function patchApp(text) {
  if (text.includes('financeRouter') || text.includes('/api/v1/operations/finance')) {
    return text;
  }
  const anchor = "import express from 'express';";
  const mount = 'app.use(notFoundHandler);';
  if (!text.includes(anchor) || !text.includes(mount)) {
    throw new Error('apps/api/src/app.ts has unexpected structure. Stopped without changes.');
  }
  const nl = endline(text);
  return text.replace(anchor, anchor + nl + "import { financeRouter } from './modules/finance/finance.routes';")
    .replace(mount, "app.use('/api/v1/operations/finance', financeRouter);" + nl + mount);
}

function patchPackage(text) {
  const pkg = JSON.parse(text);
  if (typeof pkg.scripts?.test !== 'string' || !pkg.scripts.test.includes('tsx --test')) {
    throw new Error('API test script not recognized. Stopped without changes.');
  }
  const addition = 'test/finance-payments.test.ts';
  if (pkg.scripts.test.includes(addition)) {
    return text;
  }
  const oldValue = JSON.stringify(pkg.scripts.test);
  const newer = JSON.stringify(pkg.scripts.test + ' ' + addition);
  const updated = text.replace(oldValue, newer);
  JSON.parse(updated);
  return updated;
}

function patchSchema(text) {
  if (text.includes('quoteId') && text.includes('provider') && text.includes('currency')) {
    return text;
  }

  let updated = text;
  const nl = endline(text);

  // 1. Add payments relation to Quote model if not present
  if (!text.includes('payments Payment[]') && !text.includes('payments      Payment[]')) {
    updated = updated.replace(
      /model Quote \{([\s\S]*?)\n\}/,
      (match, p1) => `model Quote {${p1}${nl}  payments      Payment[]${nl}}`
    );
  }

  // 2. Synchronize model Payment with migration 2 fields
  const oldPaymentPattern = /model Payment \{[\s\S]*?\n\}/;
  const newPaymentModel = [
    'model Payment {',
    '  id                      String        @id @default(uuid()) @db.Uuid',
    '  reservationId           String        @map("reservation_id") @db.Uuid',
    '  reservation             Reservation   @relation(fields: [reservationId], references: [id])',
    '  quoteId                 String?       @map("quote_id") @db.Uuid',
    '  quote                   Quote?        @relation(fields: [quoteId], references: [id])',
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
    '  updatedAt               DateTime      @default(now()) @updatedAt @map("updated_at") @db.Timestamptz',
    '',
    '  @@index([reservationId, status])',
    '  @@map("payments")',
    '}'
  ].join(nl);

  if (oldPaymentPattern.test(updated)) {
    updated = updated.replace(oldPaymentPattern, newPaymentModel);
  }

  return updated;
}

function backupPath(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  for (let n = 1; fs.existsSync(candidate); n += 1) {
    candidate = target + '.bak-' + stamp + '-' + n;
  }
  return candidate;
}

function main() {
  if (!fs.existsSync(path.join(root, 'package.json')) ||
      !fs.existsSync(path.join(root, 'packages/database/prisma/schema.prisma'))) {
    throw new Error('Run from the EventHall project root. No changes made.');
  }

  const creations = [...newFiles.entries()].map(([relative, contents]) => ({
    relative, target: resolveSafe(relative), contents
  }));

  const patchers = [patchIndex, patchApp, patchPackage, patchSchema];
  const changes = patchedPaths.map((relative, index) => {
    const target = resolveSafe(relative);
    if (!fs.existsSync(target)) throw new Error('Required existing file missing: ' + relative);
    expectRegular(target, relative);
    return { relative, target, contents: patchers[index](fs.readFileSync(target, 'utf8')) };
  });

  const all = [...creations, ...changes];
  console.log('EventHall Batch 25 targets (' + all.length + '):');
  for (const item of all) console.log('  ' + item.relative + ' — ' + (fs.existsSync(item.target) ? 'existing' : 'new'));

  const conflicts = creations.filter((item) => fs.existsSync(item.target));
  for (const item of conflicts) expectRegular(item.target, item.relative);
  if (conflicts.length) throw new Error('New file target(s) already exist: ' + conflicts.map((c) => c.relative).join(', ') + '. No changes made.');

  if (dryRun) {
    console.log('[DRY RUN] Validation passed. Run with --force to apply.');
    return;
  }
  if (!force) throw new Error('Existing files need patching. Re-run with --force to back them up first. No changes made.');

  const backups = changes.map((item) => ({ ...item, backup: backupPath(item.target) }));
  for (const item of backups) {
    fs.copyFileSync(item.target, item.backup, fs.constants.COPYFILE_EXCL);
    console.log('Backup: ' + path.relative(root, item.backup));
  }
  for (const item of creations) {
    fs.mkdirSync(path.dirname(item.target), { recursive: true });
    fs.writeFileSync(item.target, item.contents, { encoding: 'utf8', flag: 'wx' });
    console.log('Created: ' + item.relative);
  }
  for (const item of changes) {
    fs.writeFileSync(item.target, item.contents, { encoding: 'utf8', flag: 'w' });
    console.log('Patched: ' + item.relative);
  }
  console.log('Batch 25 applied successfully.');
}

try { main(); } catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}