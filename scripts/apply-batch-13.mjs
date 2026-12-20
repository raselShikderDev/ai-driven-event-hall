#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknownArgs = args.filter((arg) => !['--dry-run', '--force'].includes(arg));
if (unknownArgs.length > 0) {
  console.error(`Unknown argument(s): ${unknownArgs.join(', ')}`);
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
const manifest = new Map([
  [
    'packages/shared-types/src/portal-quotes.ts',
    `import { z } from 'zod';
import { QuoteResponseSchema } from './quote-lifecycle';

export const AcceptQuoteInputSchema = z.object({
  expectedVersion: z.number().int().positive(),
  acceptTerms: z.literal(true, {
    errorMap: () => ({ message: 'You must explicitly review and accept the venue terms and conditions.' })
  })
}).strict();

export const AcceptQuoteResponseSchema = z.object({
  quote: QuoteResponseSchema,
  message: z.string()
}).strict();

export type AcceptQuoteInput = z.infer<typeof AcceptQuoteInputSchema>;
export type AcceptQuoteResponse = z.infer<typeof AcceptQuoteResponseSchema>;
`
  ],
  [
    'apps/api/src/modules/quotes/quotes-prisma.repository.ts',
    `import { prisma } from '@eventhall/database';
import type { QuotesRepository, QuoteRecord } from './quotes.service';
import type { QuoteStatus } from '@eventhall/shared-types';

export interface ExtendedQuotesRepository extends QuotesRepository {
  findWithReservationCustomer(quoteId: string): Promise<{ quote: QuoteRecord; customerId: string } | null>;
  acceptQuoteTransaction(
    quoteId: string,
    userId: string,
    ipAddress?: string
  ): Promise<QuoteRecord>;
}

export const prismaQuotesRepository: ExtendedQuotesRepository = {
  async findLatestByReservation(reservationId: string): Promise<QuoteRecord | null> {
    const row = await (prisma as any).quote.findFirst({
      where: { reservationId },
      orderBy: { version: 'desc' }
    });
    if (!row) return null;
    return {
      id: row.id,
      reservationId: row.reservationId,
      version: row.version,
      status: row.status as QuoteStatus,
      currency: 'USD',
      lines: row.lineItemsJson || [],
      subtotalMinor: row.totalCents,
      depositRequiredMinor: row.depositCents,
      termsContent: row.termsContent,
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      createdAt: row.createdAt
    };
  },

  async findById(id: string): Promise<QuoteRecord | null> {
    const row = await (prisma as any).quote.findUnique({
      where: { id }
    });
    if (!row) return null;
    return {
      id: row.id,
      reservationId: row.reservationId,
      version: row.version,
      status: row.status as QuoteStatus,
      currency: 'USD',
      lines: row.lineItemsJson || [],
      subtotalMinor: row.totalCents,
      depositRequiredMinor: row.depositCents,
      termsContent: row.termsContent,
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      createdAt: row.createdAt
    };
  },

  async findWithReservationCustomer(quoteId: string) {
    const row = await (prisma as any).quote.findUnique({
      where: { id: quoteId },
      include: {
        reservation: {
          select: { customerId: true }
        }
      }
    });
    if (!row) return null;
    return {
      quote: {
        id: row.id,
        reservationId: row.reservationId,
        version: row.version,
        status: row.status as QuoteStatus,
        currency: 'USD',
        lines: row.lineItemsJson || [],
        subtotalMinor: row.totalCents,
        depositRequiredMinor: row.depositCents,
        termsContent: row.termsContent,
        expiresAt: row.expiresAt,
        acceptedAt: row.acceptedAt,
        createdAt: row.createdAt
      },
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
        expiresAt: new Date(Date.now() + 72 * 3600 * 1000)
      }
    });
    return {
      id: row.id,
      reservationId: row.reservationId,
      version: row.version,
      status: row.status as QuoteStatus,
      currency: record.currency,
      lines: record.lines,
      subtotalMinor: row.totalCents,
      depositRequiredMinor: row.depositCents,
      termsContent: row.termsContent,
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      createdAt: row.createdAt
    };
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
    return {
      id: row.id,
      reservationId: row.reservationId,
      version: row.version,
      status: row.status as QuoteStatus,
      currency: 'USD',
      lines: row.lineItemsJson || [],
      subtotalMinor: row.totalCents,
      depositRequiredMinor: row.depositCents,
      termsContent: row.termsContent,
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      createdAt: row.createdAt
    };
  },

  async acceptQuoteTransaction(quoteId: string, userId: string, ipAddress?: string) {
    return await (prisma as any).$transaction(async (tx: any) => {
      const now = new Date();
      const updated = await tx.quote.update({
        where: { id: quoteId },
        data: {
          status: 'ACCEPTED',
          acceptedAt: now
        }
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

      return {
        id: updated.id,
        reservationId: updated.reservationId,
        version: updated.version,
        status: updated.status as QuoteStatus,
        currency: 'USD',
        lines: updated.lineItemsJson || [],
        subtotalMinor: updated.totalCents,
        depositRequiredMinor: updated.depositCents,
        termsContent: updated.termsContent,
        expiresAt: updated.expiresAt,
        acceptedAt: updated.acceptedAt,
        createdAt: updated.createdAt
      };
    });
  }
};
`
  ],
  [
    'apps/api/src/modules/quotes/portal-quotes.routes.ts',
    `import { Router, Request, Response, NextFunction } from 'express';
import { requireAuth } from '../auth/auth.middleware';
import {
  acceptCustomerQuote,
  type ExtendedQuotesRepository,
  type CustomerQuoteView
} from './quotes.service';
import { prismaQuotesRepository } from './quotes-prisma.repository';
import { mapQuoteToResponse } from './quotes.service';

export function createPortalQuotesRouter(repository: ExtendedQuotesRepository = prismaQuotesRepository): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const caller = req.user!;
      const data = await repository.findWithReservationCustomer(req.params.id);

      if (!data) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Quote not found.' } });
        return;
      }

      const isOwner = data.customerId === caller.sub;
      const isStaff = ['SUPER_ADMIN', 'VENUE_MANAGER', 'COORDINATOR'].includes(caller.role);

      if (!isOwner && !isStaff) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'You do not have access to view this quote.' }
        });
        return;
      }

      res.status(200).json({ quote: mapQuoteToResponse(data.quote) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/accept', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const caller = req.user!;
      const quoteId = req.params.id;
      const ipAddress = req.ip || req.socket.remoteAddress;

      const updatedQuote = await acceptCustomerQuote(
        repository,
        quoteId,
        caller.sub,
        req.body,
        ipAddress
      );

      res.status(200).json({
        quote: updatedQuote,
        message: 'Quote terms accepted successfully. Please proceed with deposit payment to confirm reservation.'
      });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: err.message } });
        return;
      }
      if (err.message === 'QUOTE_NOT_FOUND') {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Quote not found.' } });
        return;
      }
      if (err.message === 'FORBIDDEN_QUOTE_OWNERSHIP') {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'Only the reservation owner can accept this quote.' }
        });
        return;
      }
      if (err.message === 'VERSION_MISMATCH') {
        res.status(409).json({
          error: { code: 'VERSION_MISMATCH', message: 'The quote version submitted does not match the active version.' }
        });
        return;
      }
      if (err.message === 'QUOTE_EXPIRED') {
        res.status(409).json({
          error: { code: 'QUOTE_EXPIRED', message: 'This quote has expired. Please contact venue staff for a refreshed quote.' }
        });
        return;
      }
      if (err.message === 'INVALID_QUOTE_STATUS') {
        res.status(409).json({
          error: { code: 'INVALID_STATE_TRANSITION', message: 'Only active SENT quotes can be accepted.' }
        });
        return;
      }
      next(err);
    }
  });

  return router;
}

export const portalQuotesRouter = createPortalQuotesRouter();
`
  ],
  [
    'apps/api/test/portal-quotes.test.ts',
    `import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createPortalQuotesRouter } from '../src/modules/quotes/portal-quotes.routes';
import { signToken } from '../src/modules/auth/auth.service';
import type { ExtendedQuotesRepository } from '../src/modules/quotes/quotes.service';
import type { QuoteRecord } from '../src/modules/quotes/quotes.service';

const customerAId = '11111111-1111-4111-8111-111111111111';
const customerBId = '22222222-2222-4222-8222-222222222222';

const customerAToken = signToken({
  sub: customerAId,
  email: 'customera@example.com',
  role: 'CUSTOMER',
  fullName: 'Customer Alice'
});

const customerBToken = signToken({
  sub: customerBId,
  email: 'customerb@example.com',
  role: 'CUSTOMER',
  fullName: 'Customer Bob'
});

function createMemoryPortalRepository(): ExtendedQuotesRepository {
  const quotes = new Map<string, { quote: QuoteRecord; customerId: string }>();

  // Seed a standard SENT unexpired quote owned by Alice
  quotes.set('q-alice-valid', {
    quote: {
      id: 'q-alice-valid',
      reservationId: 'res-alice-1',
      version: 1,
      status: 'SENT',
      currency: 'USD',
      lines: [{ code: 'ROOM', description: 'Main Ballroom', quantity: 1, unitPriceMinor: 100000, amountMinor: 100000 }],
      subtotalMinor: 100000,
      depositRequiredMinor: 50000,
      termsContent: 'Official venue booking policy and terms agreement.',
      expiresAt: new Date(Date.now() + 48 * 3600 * 1000), // 48h in future
      acceptedAt: null,
      createdAt: new Date()
    },
    customerId: customerAId
  });

  // Seed an EXPIRED quote owned by Alice
  quotes.set('q-alice-expired', {
    quote: {
      id: 'q-alice-expired',
      reservationId: 'res-alice-2',
      version: 1,
      status: 'SENT',
      currency: 'USD',
      lines: [{ code: 'ROOM', description: 'Small Hall', quantity: 1, unitPriceMinor: 50000, amountMinor: 50000 }],
      subtotalMinor: 50000,
      depositRequiredMinor: 25000,
      termsContent: 'Expired quote terms.',
      expiresAt: new Date(Date.now() - 3600 * 1000), // 1h ago
      acceptedAt: null,
      createdAt: new Date()
    },
    customerId: customerAId
  });

  return {
    async findLatestByReservation(reservationId: string) {
      for (const item of quotes.values()) {
        if (item.quote.reservationId === reservationId) return item.quote;
      }
      return null;
    },
    async findById(id: string) {
      const found = quotes.get(id);
      return found ? found.quote : null;
    },
    async findWithReservationCustomer(quoteId: string) {
      const found = quotes.get(quoteId);
      return found ? { quote: found.quote, customerId: found.customerId } : null;
    },
    async createDraft(record) {
      const id = 'q-' + Math.random().toString(36).slice(2, 9);
      const quote = { ...record, id, createdAt: new Date() };
      quotes.set(id, { quote, customerId: customerAId });
      return quote;
    },
    async supersedeOlderDrafts() {},
    async updateStatus(id: string, status: any, expiresAt?: Date) {
      const found = quotes.get(id);
      if (!found) throw new Error('Not found');
      found.quote.status = status;
      if (expiresAt) found.quote.expiresAt = expiresAt;
      if (status === 'ACCEPTED') found.quote.acceptedAt = new Date();
      return found.quote;
    },
    async acceptQuoteTransaction(quoteId: string) {
      const found = quotes.get(quoteId);
      if (!found) throw new Error('Not found');
      found.quote.status = 'ACCEPTED';
      found.quote.acceptedAt = new Date();
      return found.quote;
    }
  };
}

function appWithRepo(repo: ExtendedQuotesRepository) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/portal/me/quotes', createPortalQuotesRouter(repo));
  return app;
}

test('GET /api/v1/portal/me/quotes/:id rejects unauthenticated with 401', async () => {
  const app = appWithRepo(createMemoryPortalRepository());
  const res = await request(app).get('/api/v1/portal/me/quotes/q-alice-valid');
  assert.equal(res.status, 401);
});

test('Customer Alice can view her own quote', async () => {
  const app = appWithRepo(createMemoryPortalRepository());
  const res = await request(app)
    .get('/api/v1/portal/me/quotes/q-alice-valid')
    .set('Authorization', 'Bearer ' + customerAToken);

  assert.equal(res.status, 200);
  assert.equal(res.body.quote.id, 'q-alice-valid');
  assert.equal(res.body.quote.subtotalMinor, 100000);
});

test('Customer Bob is forbidden (403) from inspecting Alice quote', async () => {
  const app = appWithRepo(createMemoryPortalRepository());
  const res = await request(app)
    .get('/api/v1/portal/me/quotes/q-alice-valid')
    .set('Authorization', 'Bearer ' + customerBToken);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('Accepting quote with wrong version fails with 409 VERSION_MISMATCH', async () => {
  const app = appWithRepo(createMemoryPortalRepository());
  const res = await request(app)
    .post('/api/v1/portal/me/quotes/q-alice-valid/accept')
    .set('Authorization', 'Bearer ' + customerAToken)
    .send({
      expectedVersion: 99,
      acceptTerms: true
    });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'VERSION_MISMATCH');
});

test('Accepting expired quote fails with 409 QUOTE_EXPIRED', async () => {
  const app = appWithRepo(createMemoryPortalRepository());
  const res = await request(app)
    .post('/api/v1/portal/me/quotes/q-alice-expired/accept')
    .set('Authorization', 'Bearer ' + customerAToken)
    .send({
      expectedVersion: 1,
      acceptTerms: true
    });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'QUOTE_EXPIRED');
});

test('Alice accepts her valid quote, transitioning to ACCEPTED without auto-confirming reservation', async () => {
  const app = appWithRepo(createMemoryPortalRepository());
  const res = await request(app)
    .post('/api/v1/portal/me/quotes/q-alice-valid/accept')
    .set('Authorization', 'Bearer ' + customerAToken)
    .send({
      expectedVersion: 1,
      acceptTerms: true
    });

  assert.equal(res.status, 200);
  assert.equal(res.body.quote.status, 'ACCEPTED');
  assert.notEqual(res.body.quote.acceptedAt, null);
  assert.match(res.body.message, /deposit payment/i);
});

test('Re-accepting an already accepted quote returns 409 INVALID_STATE_TRANSITION', async () => {
  const repo = createMemoryPortalRepository();
  const app = appWithRepo(repo);

  // First acceptance
  await request(app)
    .post('/api/v1/portal/me/quotes/q-alice-valid/accept')
    .set('Authorization', 'Bearer ' + customerAToken)
    .send({ expectedVersion: 1, acceptTerms: true });

  // Second attempt
  const res = await request(app)
    .post('/api/v1/portal/me/quotes/q-alice-valid/accept')
    .set('Authorization', 'Bearer ' + customerAToken)
    .send({ expectedVersion: 1, acceptTerms: true });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'INVALID_STATE_TRANSITION');
});
`
  ]
]);

function backupFile(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${target}.bak-${stamp}`;
  fs.copyFileSync(target, backup);
  console.log(`Backup: ${path.relative(root, backup)}`);
}

function patchSharedTypesIndex(content) {
  if (content.includes('./portal-quotes')) return content;
  return content.trimEnd() + "\nexport * from './portal-quotes';\n";
}

function patchQuotesService(content) {
  if (content.includes('acceptCustomerQuote')) return content;

  const addition = `
export interface ExtendedQuotesRepository extends QuotesRepository {
  findWithReservationCustomer(quoteId: string): Promise<{ quote: QuoteRecord; customerId: string } | null>;
  acceptQuoteTransaction(quoteId: string, userId: string, ipAddress?: string): Promise<QuoteRecord>;
}

export async function acceptCustomerQuote(
  repository: ExtendedQuotesRepository,
  quoteId: string,
  userId: string,
  rawInput: unknown,
  ipAddress?: string
): Promise<QuoteResponse> {
  const input = AcceptQuoteInputSchema.parse(rawInput);
  const data = await repository.findWithReservationCustomer(quoteId);

  if (!data) {
    throw new Error('QUOTE_NOT_FOUND');
  }

  if (data.customerId !== userId) {
    throw new Error('FORBIDDEN_QUOTE_OWNERSHIP');
  }

  const { quote } = data;

  if (quote.status !== 'SENT') {
    throw new Error('INVALID_QUOTE_STATUS');
  }

  if (quote.version !== input.expectedVersion) {
    throw new Error('VERSION_MISMATCH');
  }

  if (quote.expiresAt && quote.expiresAt.getTime() < Date.now()) {
    throw new Error('QUOTE_EXPIRED');
  }

  const accepted = await repository.acceptQuoteTransaction(quoteId, userId, ipAddress);
  return mapQuoteToResponse(accepted);
}
`;
  let next = content;
  if (!next.includes('AcceptQuoteInputSchema')) {
    next = next.replace(
      "import {",
      "import {\n  AcceptQuoteInputSchema,"
    );
  }
  return next.trimEnd() + "\n" + addition;
}

function patchApp(content) {
  if (content.includes('portalQuotesRouter')) return content;

  let next = content.replace(
    "import { operationsQuotesRouter } from './modules/quotes/quotes.routes';",
    "import { operationsQuotesRouter } from './modules/quotes/quotes.routes';\nimport { portalQuotesRouter } from './modules/quotes/portal-quotes.routes';"
  );

  next = next.replace(
    "app.use('/api/v1/operations/quotes', operationsQuotesRouter);",
    "app.use('/api/v1/operations/quotes', operationsQuotesRouter);\napp.use('/api/v1/portal/me/quotes', portalQuotesRouter);"
  );

  return next;
}

function patchPackageJson(content) {
  const pkg = JSON.parse(content);
  if (pkg.scripts && pkg.scripts.test && !pkg.scripts.test.includes('test/portal-quotes.test.ts')) {
    pkg.scripts.test += ' test/portal-quotes.test.ts';
  }
  return JSON.stringify(pkg, null, 2) + '\n';
}

function main() {
  console.log('EventHall Batch 13 targets:');
  for (const [relPath] of manifest) {
    console.log(`  ${relPath} — create`);
  }
  console.log('  packages/shared-types/src/index.ts — modify');
  console.log('  apps/api/src/modules/quotes/quotes.service.ts — modify');
  console.log('  apps/api/src/app.ts — modify');
  console.log('  apps/api/package.json — modify');

  if (dryRun) {
    console.log('[DRY RUN] No files written.');
    return;
  }

  // Backup existing files
  const toBackup = [
    'packages/shared-types/src/index.ts',
    'apps/api/src/modules/quotes/quotes.service.ts',
    'apps/api/src/app.ts',
    'apps/api/package.json'
  ];

  for (const rel of toBackup) {
    const p = path.join(root, rel);
    if (fs.existsSync(p)) backupFile(p);
  }

  // Write new files
  for (const [relPath, content] of manifest) {
    const target = path.join(root, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
    console.log(`Wrote: ${relPath}`);
  }

  // Patch existing files
  const sharedTypesIndexPath = path.join(root, 'packages/shared-types/src/index.ts');
  fs.writeFileSync(sharedTypesIndexPath, patchSharedTypesIndex(fs.readFileSync(sharedTypesIndexPath, 'utf8')), 'utf8');
  console.log('Updated: packages/shared-types/src/index.ts');

  const quotesServicePath = path.join(root, 'apps/api/src/modules/quotes/quotes.service.ts');
  fs.writeFileSync(quotesServicePath, patchQuotesService(fs.readFileSync(quotesServicePath, 'utf8')), 'utf8');
  console.log('Updated: apps/api/src/modules/quotes/quotes.service.ts');

  const appPath = path.join(root, 'apps/api/src/app.ts');
  fs.writeFileSync(appPath, patchApp(fs.readFileSync(appPath, 'utf8')), 'utf8');
  console.log('Updated: apps/api/src/app.ts');

  const pkgPath = path.join(root, 'apps/api/package.json');
  fs.writeFileSync(pkgPath, patchPackageJson(fs.readFileSync(pkgPath, 'utf8')), 'utf8');
  console.log('Updated: apps/api/package.json');

  console.log('Batch 13 written successfully.');
}

main();