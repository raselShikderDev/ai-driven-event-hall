#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');

const root = fs.realpathSync(process.cwd());
if (!fs.existsSync(path.join(root, 'apps', 'api', 'src', 'app.ts'))) {
  console.error('Run from EventHall root. apps/api/src/app.ts not found.');
  process.exit(1);
}

const manifest = new Map([
  [
    'apps/api/test/quotes-atomic.test.ts',
    `import assert from 'node:assert/strict';
import test from 'node:test';
import request from 'supertest';
import { app } from '../src/app';
import {
  draftQuote,
  sendQuote,
  acceptCustomerQuote,
  type ExtendedQuotesRepository,
  type QuoteRecord
} from '../src/modules/quotes/quotes.service';

function createMockAtomicRepo(initialQuote: QuoteRecord, customerId: string): ExtendedQuotesRepository {
  let currentQuote: QuoteRecord = { ...initialQuote };
  let auditLogsCount = 0;

  return {
    async findLatestByReservation() { return currentQuote; },
    async findById(id: string) { return currentQuote.id === id ? currentQuote : null; },
    async createDraft(rec) {
      currentQuote = {
        ...rec,
        id: '99999999-9999-4999-8999-999999999999',
        createdAt: new Date()
      };
      return currentQuote;
    },
    async supersedeOlderDrafts() {},
    async updateStatus(id: string, status, expiresAt) {
      currentQuote.status = status;
      if (expiresAt !== undefined) currentQuote.expiresAt = expiresAt;
      return currentQuote;
    },
    async findWithReservationCustomer(quoteId: string) {
      if (currentQuote.id !== quoteId) return null;
      return { quote: currentQuote, customerId };
    },
    async acceptQuoteTransaction(quoteId: string, userId: string, expectedVersion?: number, ipAddress?: string) {
      if (currentQuote.id !== quoteId) throw new Error('QUOTE_NOT_FOUND');
      if (expectedVersion !== undefined && currentQuote.version !== expectedVersion) {
        throw new Error('VERSION_MISMATCH');
      }
      if (currentQuote.status !== 'SENT') {
        throw new Error('CONCURRENT_MODIFICATION');
      }

      // Simulate atomic conditional update: status='SENT' -> 'ACCEPTED'
      currentQuote.status = 'ACCEPTED';
      currentQuote.acceptedAt = new Date();
      auditLogsCount += 1;
      return currentQuote;
    }
  };
}

test('draftQuote creates drafts with null expiresAt (no synthetic date assumed)', async () => {
  const repo = createMockAtomicRepo({
    id: '11111111-1111-4111-8111-111111111111',
    reservationId: '22222222-2222-4222-8222-222222222222',
    version: 1,
    status: 'DRAFT',
    currency: 'USD',
    lines: [],
    subtotalMinor: 10000,
    depositRequiredMinor: 5000,
    termsContent: 'Standard terms',
    expiresAt: null,
    acceptedAt: null,
    createdAt: new Date()
  }, 'cust-1');

  const draft = await draftQuote(repo, {
    reservationId: '22222222-2222-4222-8222-222222222222',
    currency: 'USD',
    lines: [{ code: 'HALL', description: 'Main Hall', quantity: 1, unitPriceMinor: 50000 }],
    termsContent: 'Legal agreement terms of service.'
  });

  assert.equal(draft.expiresAt, null);
  assert.equal(draft.status, 'DRAFT');
});

test('sendQuote rejects if no expiry duration is provided and VENUE_HOLD_EXPIRY_HOURS is unset', async () => {
  const previous = process.env.VENUE_HOLD_EXPIRY_HOURS;
  delete process.env.VENUE_HOLD_EXPIRY_HOURS;

  const repo = createMockAtomicRepo({
    id: '33333333-3333-4333-8333-333333333333',
    reservationId: '22222222-2222-4222-8222-222222222222',
    version: 1,
    status: 'DRAFT',
    currency: 'USD',
    lines: [],
    subtotalMinor: 10000,
    depositRequiredMinor: 5000,
    termsContent: 'Standard terms',
    expiresAt: null,
    acceptedAt: null,
    createdAt: new Date()
  }, 'cust-1');

  try {
    await assert.rejects(
      async () => {
        await sendQuote(repo, '33333333-3333-4333-8333-333333333333', {});
      },
      (err: any) => {
        return err.message === 'VENUE_HOLD_EXPIRY_UNCONFIGURED';
      }
    );
  } finally {
    if (previous !== undefined) process.env.VENUE_HOLD_EXPIRY_HOURS = previous;
  }
});

test('sendQuote honors explicit expiryHours parameter', async () => {
  const repo = createMockAtomicRepo({
    id: '44444444-4444-4444-8444-444444444444',
    reservationId: '22222222-2222-4222-8222-222222222222',
    version: 1,
    status: 'DRAFT',
    currency: 'USD',
    lines: [],
    subtotalMinor: 10000,
    depositRequiredMinor: 5000,
    termsContent: 'Standard terms',
    expiresAt: null,
    acceptedAt: null,
    createdAt: new Date()
  }, 'cust-1');

  const sent = await sendQuote(repo, '44444444-4444-4444-8444-444444444444', { expiryHours: 24 });
  assert.equal(sent.status, 'SENT');
  assert.notEqual(sent.expiresAt, null);
});

test('concurrent acceptance attempts allow only one execution to succeed', async () => {
  const repo = createMockAtomicRepo({
    id: '55555555-5555-4555-8555-555555555555',
    reservationId: '22222222-2222-4222-8222-222222222222',
    version: 1,
    status: 'SENT',
    currency: 'USD',
    lines: [],
    subtotalMinor: 10000,
    depositRequiredMinor: 5000,
    termsContent: 'Standard terms',
    expiresAt: new Date(Date.now() + 100000),
    acceptedAt: null,
    createdAt: new Date()
  }, 'cust-alice');

  // First customer acceptance succeeds
  const first = await acceptCustomerQuote(repo, '55555555-5555-4555-8555-555555555555', 'cust-alice', {
    expectedVersion: 1,
    acceptTerms: true
  });
  assert.equal(first.status, 'ACCEPTED');

  // Second concurrent or replay attempt fails immediately with state conflict
  await assert.rejects(
    async () => {
      await acceptCustomerQuote(repo, '55555555-5555-4555-8555-555555555555', 'cust-alice', {
        expectedVersion: 1,
        acceptTerms: true
      });
    },
    (err: any) => err.message === 'INVALID_QUOTE_STATUS' || err.message === 'CONCURRENT_MODIFICATION'
  );
});

test('Express app mounts operations quotes and portal quotes endpoints', async () => {
  const resOperations = await request(app).get('/api/v1/operations/quotes/00000000-0000-0000-0000-000000000000');
  // Unauthorized because it requires staff token
  assert.equal(resOperations.status, 401);

  const resPortal = await request(app).get('/api/v1/portal/me/quotes/00000000-0000-0000-0000-000000000000');
  // Unauthorized because it requires customer token
  assert.equal(resPortal.status, 401);
});
`
  ]
]);

function backupFile(filePath) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${filePath}.bak-${stamp}`;
  fs.copyFileSync(filePath, backup);
  console.log(`Backup: ${path.relative(root, backup)}`);
}

function patchSchema() {
  const schemaPath = path.join(root, 'packages', 'database', 'prisma', 'schema.prisma');
  let content = fs.readFileSync(schemaPath, 'utf8');
  if (content.includes('expiresAt     DateTime?') || content.includes('expiresAt DateTime?')) {
    return;
  }
  backupFile(schemaPath);
  content = content.replace(
    /expiresAt\s+DateTime\s+@map\("expires_at"\)\s+@db\.Timestamptz/,
    'expiresAt     DateTime?    @map("expires_at") @db.Timestamptz'
  );
  fs.writeFileSync(schemaPath, content, 'utf8');
  console.log('Patched: packages/database/prisma/schema.prisma (nullable expiresAt)');
}

function patchQuotesService() {
  const servicePath = path.join(root, 'apps', 'api', 'src', 'modules', 'quotes', 'quotes.service.ts');
  backupFile(servicePath);
  let content = fs.readFileSync(servicePath, 'utf8');

  // Replace resolveExpiryHours to throw instead of hardcoding 72
  content = content.replace(
    /function resolveExpiryHours[\s\S]*?return 72;\s*\}/,
    `function resolveExpiryHours(explicitHours?: number): number {
  if (explicitHours !== undefined && explicitHours > 0) return explicitHours;
  const envHours = process.env.VENUE_HOLD_EXPIRY_HOURS;
  if (envHours && envHours.trim() !== '') {
    const parsed = Number(envHours.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  throw new Error('VENUE_HOLD_EXPIRY_UNCONFIGURED');
}`
  );

  // Update ExtendedQuotesRepository interface to include optional expectedVersion
  content = content.replace(
    /acceptQuoteTransaction\(quoteId: string, userId: string, ipAddress\?: string\): Promise<QuoteRecord>;/,
    'acceptQuoteTransaction(quoteId: string, userId: string, expectedVersion?: number, ipAddress?: string): Promise<QuoteRecord>;'
  );

  // Pass input.expectedVersion to repository.acceptQuoteTransaction
  content = content.replace(
    /await repository\.acceptQuoteTransaction\(quoteId, userId, ipAddress\);/,
    'await repository.acceptQuoteTransaction(quoteId, userId, input.expectedVersion, ipAddress);'
  );

  fs.writeFileSync(servicePath, content, 'utf8');
  console.log('Patched: apps/api/src/modules/quotes/quotes.service.ts (no 72h default, versioned transaction)');
}

function patchPrismaQuotesRepo() {
  const repoPath = path.join(root, 'apps', 'api', 'src', 'modules', 'quotes', 'quotes-prisma.repository.ts');
  backupFile(repoPath);

  const newContent = `import { prisma } from '@eventhall/database';
import type { QuotesRepository, QuoteRecord } from './quotes.service';
import type { QuoteStatus } from '@eventhall/shared-types';

export interface ExtendedQuotesRepository extends QuotesRepository {
  findWithReservationCustomer(quoteId: string): Promise<{ quote: QuoteRecord; customerId: string } | null>;
  acceptQuoteTransaction(
    quoteId: string,
    userId: string,
    expectedVersion?: number,
    ipAddress?: string
  ): Promise<QuoteRecord>;
}

function mapRowToQuote(row: any, currency = 'USD'): QuoteRecord {
  let lines: any[] = [];
  if (Array.isArray(row.lineItemsJson)) {
    lines = row.lineItemsJson;
  } else if (row.lineItemsJson && typeof row.lineItemsJson === 'object' && Array.isArray((row.lineItemsJson as any).lines)) {
    lines = (row.lineItemsJson as any).lines;
  }

  return {
    id: row.id,
    reservationId: row.reservationId,
    version: row.version,
    status: row.status as QuoteStatus,
    currency,
    lines,
    subtotalMinor: row.totalCents,
    depositRequiredMinor: row.depositCents,
    termsContent: row.termsContent,
    expiresAt: row.expiresAt,
    acceptedAt: row.acceptedAt,
    createdAt: row.createdAt
  };
}

export const prismaQuotesRepository: ExtendedQuotesRepository = {
  async findLatestByReservation(reservationId: string): Promise<QuoteRecord | null> {
    const row = await (prisma as any).quote.findFirst({
      where: { reservationId },
      orderBy: { version: 'desc' }
    });
    if (!row) return null;
    return mapRowToQuote(row);
  },

  async findById(id: string): Promise<QuoteRecord | null> {
    const row = await (prisma as any).quote.findUnique({
      where: { id }
    });
    if (!row) return null;
    return mapRowToQuote(row);
  },

  async findWithReservationCustomer(quoteId: string) {
    const row = await (prisma as any).quote.findUnique({
      where: { id: quoteId },
      include: {
        reservation: {
          select: { customerId: true, status: true }
        }
      }
    });
    if (!row) return null;
    return {
      quote: mapRowToQuote(row),
      customerId: row.reservation.customerId
    };
  },

  async createDraft(record) {
    const row = await (prisma as any).quote.create({
      data: {
        reservationId: record.reservationId,
        version: record.version,
        status: record.status,
        totalCents: record.subtotalMinor,
        depositCents: record.depositRequiredMinor,
        lineItemsJson: record.lines,
        termsContent: record.termsContent,
        expiresAt: null
      }
    });
    return mapRowToQuote(row, record.currency);
  },

  async supersedeOlderDrafts(reservationId: string, currentId: string) {
    await (prisma as any).quote.updateMany({
      where: {
        reservationId,
        id: { not: currentId },
        status: 'DRAFT'
      },
      data: { status: 'SUPERSEDED' }
    });
  },

  async updateStatus(id: string, status: QuoteStatus, expiresAt?: Date) {
    const data: any = { status };
    if (expiresAt !== undefined) data.expiresAt = expiresAt;
    if (status === 'ACCEPTED') data.acceptedAt = new Date();

    const row = await (prisma as any).quote.update({
      where: { id },
      data
    });
    return mapRowToQuote(row);
  },

  async acceptQuoteTransaction(quoteId: string, userId: string, expectedVersion?: number, ipAddress?: string) {
    return await (prisma as any).$transaction(async (tx: any) => {
      const now = new Date();

      const whereClause: any = {
        id: quoteId,
        status: 'SENT'
      };
      if (expectedVersion !== undefined) {
        whereClause.version = expectedVersion;
      }

      const updateResult = await tx.quote.updateMany({
        where: whereClause,
        data: {
          status: 'ACCEPTED',
          acceptedAt: now
        }
      });

      if (updateResult.count === 0) {
        throw new Error('CONCURRENT_MODIFICATION');
      }

      const updated = await tx.quote.findUniqueOrThrow({
        where: { id: quoteId }
      });

      // Immutable audit log recording legal terms acceptance
      await tx.auditLog.create({
        data: {
          userId,
          action: 'QUOTE_TERMS_ACCEPTED',
          entityType: 'QUOTE',
          entityId: quoteId,
          newData: {
            quoteId,
            version: updated.version,
            acceptedAt: now,
            termsLength: updated.termsContent.length
          },
          ipAddress: ipAddress || null,
          reason: 'Customer accepted terms of service and pricing snapshot'
        }
      });

      return mapRowToQuote(updated);
    });
  }
};
`;
  fs.writeFileSync(repoPath, newContent, 'utf8');
  console.log('Patched: apps/api/src/modules/quotes/quotes-prisma.repository.ts (atomic transactions & clean mappings)');
}

function patchQuotesRoutes() {
  const routesPath = path.join(root, 'apps', 'api', 'src', 'modules', 'quotes', 'quotes.routes.ts');
  let content = fs.readFileSync(routesPath, 'utf8');
  if (!content.includes('operationsQuotesRouter')) {
    backupFile(routesPath);
    content += `\nimport { prismaQuotesRepository } from './quotes-prisma.repository';\nexport const operationsQuotesRouter = createQuotesRouter(prismaQuotesRepository);\n`;
    fs.writeFileSync(routesPath, content, 'utf8');
    console.log('Patched: apps/api/src/modules/quotes/quotes.routes.ts (exported operationsQuotesRouter)');
  }
}

function patchApp() {
  const appPath = path.join(root, 'apps', 'api', 'src', 'app.ts');
  backupFile(appPath);

  const cleanApp = `import express from 'express';
import cookieParser from 'cookie-parser';
import { errorHandler, notFoundHandler } from './shared/errors';
import { healthRouter } from './modules/health/health.routes';
import { authRouter } from './modules/auth/auth.routes';
import { ownerRouter } from './modules/owner-staff/owner-staff.routes';
import { apiConfig } from './config';
import { spacesRouter } from './modules/spaces/spaces.routes';
import { inquiriesRouter } from './modules/inquiries/inquiries.routes';
import { operationsInquiriesRouter } from './modules/operations-inquiries/operations-inquiries.routes';
import { operationsQuotesRouter } from './modules/quotes/quotes.routes';
import { portalQuotesRouter } from './modules/quotes/portal-quotes.routes';

export const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser(apiConfig.cookieSecret));

app.use('/api/v1/health', healthRouter);
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/owner', ownerRouter);
app.use('/api/v1/spaces', spacesRouter);
app.use('/api/v1/inquiries', inquiriesRouter);
app.use('/api/v1/operations/inquiries', operationsInquiriesRouter);
app.use('/api/v1/operations/quotes', operationsQuotesRouter);
app.use('/api/v1/portal/me/quotes', portalQuotesRouter);

app.use(notFoundHandler);
app.use(errorHandler);
`;
  fs.writeFileSync(appPath, cleanApp, 'utf8');
  console.log('Patched: apps/api/src/app.ts (wired production quote routers)');
}

function patchPackageJson() {
  const pkgPath = path.join(root, 'apps', 'api', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (!pkg.scripts.test.includes('test/quotes-atomic.test.ts')) {
    backupFile(pkgPath);
    pkg.scripts.test += ' test/quotes-atomic.test.ts';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
    console.log('Patched: apps/api/package.json (registered test/quotes-atomic.test.ts)');
  }
}

function main() {
  console.log('EventHall Batch 14 — Persistent Database Quote Storage & Atomic Acceptance');

  if (dryRun) {
    console.log('[DRY RUN] Will patch schema.prisma, quotes.service.ts, quotes-prisma.repository.ts, quotes.routes.ts, app.ts, package.json');
    console.log('[DRY RUN] Will create apps/api/test/quotes-atomic.test.ts');
    return;
  }

  if (!force) {
    console.log('Pass --force to apply changes and create timestamped backups.');
    return;
  }

  patchSchema();
  patchQuotesService();
  patchPrismaQuotesRepo();
  patchQuotesRoutes();
  patchApp();
  patchPackageJson();

  for (const [relPath, content] of manifest.entries()) {
    const target = path.join(root, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
    console.log(`Wrote: ${relPath}`);
  }

  console.log('Batch 14 written successfully.');
}

main();