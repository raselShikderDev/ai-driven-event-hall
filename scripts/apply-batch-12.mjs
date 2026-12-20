#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--dry-run' && arg !== '--force')) {
  console.error('Usage: node scripts/apply-batch-12.mjs [--dry-run] [--force]');
  process.exit(2);
}
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const root = fs.realpathSync(process.cwd());

const files = new Map([
  ['packages/shared-types/src/quote-lifecycle.ts', [
    "import { z } from 'zod';",
    "import { QuoteLineInputSchema } from './quotes';",
    '',
    "export const QuoteStatusEnum = z.enum(['DRAFT', 'SENT', 'ACCEPTED', 'EXPIRED', 'SUPERSEDED']);",
    'export type QuoteStatus = z.infer<typeof QuoteStatusEnum>;',
    '',
    'export const CreateQuoteDraftSchema = z.object({',
    '  reservationId: z.string().uuid(),',
    '  currency: z.string().regex(/^[A-Z]{3}$/),',
    '  lines: z.array(QuoteLineInputSchema).min(1),',
    '  termsContent: z.string().min(10),',
    '  depositCents: z.number().int().nonnegative().optional(),',
    '  depositRatio: z.number().min(0).max(1).optional(),',
    '  expiryHours: z.number().int().positive().optional()',
    '}).strict();',
    '',
    'export const SendQuoteSchema = z.object({',
    '  expiryHours: z.number().int().positive().optional()',
    '}).strict();',
    '',
    'export const QuoteResponseSchema = z.object({',
    '  id: z.string().uuid(),',
    '  reservationId: z.string().uuid(),',
    '  version: z.number().int().positive(),',
    '  status: QuoteStatusEnum,',
    '  currency: z.string().regex(/^[A-Z]{3}$/),',
    '  lines: z.array(QuoteLineInputSchema.extend({ amountMinor: z.number().int().nonnegative() })),',
    '  subtotalMinor: z.number().int().nonnegative(),',
    '  depositRequiredMinor: z.number().int().nonnegative(),',
    '  termsContent: z.string(),',
    '  expiresAt: z.string().datetime().nullable(),',
    '  acceptedAt: z.string().datetime().nullable(),',
    '  createdAt: z.string().datetime()',
    '}).strict();',
    '',
    'export type CreateQuoteDraftInput = z.infer<typeof CreateQuoteDraftSchema>;',
    'export type SendQuoteInput = z.infer<typeof SendQuoteSchema>;',
    'export type QuoteResponse = z.infer<typeof QuoteResponseSchema>;'
  ].join('\n') + '\n'],

  ['apps/api/src/modules/quotes/quotes.service.ts', [
    "import crypto from 'node:crypto';",
    "import {",
    "  CreateQuoteDraftSchema,",
    "  SendQuoteSchema,",
    "  QuoteResponseSchema,",
    "  type CreateQuoteDraftInput,",
    "  type SendQuoteInput,",
    "  type QuoteResponse,",
    "  type QuoteStatus",
    "} from '@eventhall/shared-types';",
    "import { calculateQuoteSubtotal } from './quote-pricing.service';",
    '',
    'export interface QuoteRecord {',
    '  id: string;',
    '  reservationId: string;',
    '  version: number;',
    '  status: QuoteStatus;',
    '  currency: string;',
    '  lines: Array<{ code: string; description: string; quantity: number; unitPriceMinor: number; amountMinor: number }>;',
    '  subtotalMinor: number;',
    '  depositRequiredMinor: number;',
    '  termsContent: string;',
    '  expiresAt: Date | null;',
    '  acceptedAt: Date | null;',
    '  createdAt: Date;',
    '}',
    '',
    'export interface QuotesRepository {',
    '  findLatestByReservation(reservationId: string): Promise<QuoteRecord | null>;',
    '  findById(id: string): Promise<QuoteRecord | null>;',
    '  createDraft(record: Omit<QuoteRecord, "id" | "createdAt">): Promise<QuoteRecord>;',
    '  supersedeOlderDrafts(reservationId: string, currentId: string): Promise<void>;',
    '  updateStatus(id: string, status: QuoteStatus, expiresAt?: Date): Promise<QuoteRecord>;',
    '}',
    '',
    'function resolveDepositRequired(',
    '  subtotalMinor: number,',
    '  explicitDeposit?: number,',
    '  explicitRatio?: number',
    '): number {',
    '  if (explicitDeposit !== undefined) {',
    '    if (explicitDeposit > subtotalMinor) {',
    "      throw new Error('Deposit cannot exceed total quote subtotal.');",
    '    }',
    '    return explicitDeposit;',
    '  }',
    '  if (explicitRatio !== undefined) {',
    '    return Math.round(subtotalMinor * explicitRatio);',
    '  }',
    '  const envRatio = process.env.VENUE_DEPOSIT_RATIO;',
    "  if (envRatio && envRatio.trim() !== '') {",
    '    const ratio = Number(envRatio.trim());',
    '    if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 1) {',
    '      return Math.round(subtotalMinor * ratio);',
    '    }',
    '  }',
    '  return 0;',
    '}',
    '',
    'function resolveExpiryHours(explicitHours?: number): number {',
    '  if (explicitHours !== undefined && explicitHours > 0) return explicitHours;',
    '  const envHours = process.env.VENUE_HOLD_EXPIRY_HOURS;',
    "  if (envHours && envHours.trim() !== '') {",
    '    const parsed = Number(envHours.trim());',
    '    if (Number.isFinite(parsed) && parsed > 0) return parsed;',
    '  }',
    '  return 72;',
    '}',
    '',
    'export function mapQuoteToResponse(record: QuoteRecord): QuoteResponse {',
    '  return QuoteResponseSchema.parse({',
    '    id: record.id,',
    '    reservationId: record.reservationId,',
    '    version: record.version,',
    '    status: record.status,',
    '    currency: record.currency,',
    '    lines: record.lines,',
    '    subtotalMinor: record.subtotalMinor,',
    '    depositRequiredMinor: record.depositRequiredMinor,',
    '    termsContent: record.termsContent,',
    '    expiresAt: record.expiresAt ? record.expiresAt.toISOString() : null,',
    '    acceptedAt: record.acceptedAt ? record.acceptedAt.toISOString() : null,',
    '    createdAt: record.createdAt.toISOString()',
    '  });',
    '}',
    '',
    'export async function draftQuote(',
    '  repository: QuotesRepository,',
    '  rawInput: unknown',
    '): Promise<QuoteResponse> {',
    '  const input = CreateQuoteDraftSchema.parse(rawInput);',
    '  const pricing = calculateQuoteSubtotal({ currency: input.currency, lines: input.lines });',
    '  const depositRequired = resolveDepositRequired(',
    '    pricing.subtotalMinor,',
    '    input.depositCents,',
    '    input.depositRatio',
    '  );',
    '',
    '  const latest = await repository.findLatestByReservation(input.reservationId);',
    '  const nextVersion = latest ? latest.version + 1 : 1;',
    '',
    '  const created = await repository.createDraft({',
    '    reservationId: input.reservationId,',
    '    version: nextVersion,',
    "    status: 'DRAFT',",
    '    currency: pricing.currency,',
    '    lines: pricing.lines,',
    '    subtotalMinor: pricing.subtotalMinor,',
    '    depositRequiredMinor: depositRequired,',
    '    termsContent: input.termsContent,',
    '    expiresAt: null,',
    '    acceptedAt: null',
    '  });',
    '',
    '  await repository.supersedeOlderDrafts(input.reservationId, created.id);',
    '  return mapQuoteToResponse(created);',
    '}',
    '',
    'export async function sendQuote(',
    '  repository: QuotesRepository,',
    '  quoteId: string,',
    '  rawInput: unknown',
    '): Promise<QuoteResponse> {',
    '  const input = SendQuoteSchema.parse(rawInput);',
    '  const quote = await repository.findById(quoteId);',
    '  if (!quote) {',
    "    throw new Error('QUOTE_NOT_FOUND');",
    '  }',
    "  if (quote.status !== 'DRAFT') {",
    "    throw new Error('ONLY_DRAFT_CAN_BE_SENT');",
    '  }',
    '',
    '  const hours = resolveExpiryHours(input.expiryHours);',
    '  const expiresAt = new Date(Date.now() + hours * 3600 * 1000);',
    "  const updated = await repository.updateStatus(quoteId, 'SENT', expiresAt);",
    '  return mapQuoteToResponse(updated);',
    '}'
  ].join('\n') + '\n'],

  ['apps/api/src/modules/quotes/quotes.routes.ts', [
    "import { Router } from 'express';",
    "import { requireAuth, requireRole } from '../auth/auth.middleware';",
    "import {",
    "  draftQuote,",
    "  sendQuote,",
    "  mapQuoteToResponse,",
    "  type QuotesRepository",
    "} from './quotes.service';",
    '',
    'const ALLOWED_STAFF = [',
    "  'SUPER_ADMIN',",
    "  'VENUE_MANAGER',",
    "  'COORDINATOR'",
    '] as const;',
    '',
    'export function createQuotesRouter(repository: QuotesRepository): Router {',
    '  const router = Router();',
    '  router.use(requireAuth);',
    '  router.use(requireRole(ALLOWED_STAFF as unknown as any));',
    '',
    '  router.post(\'/\', async (req, res, next) => {',
    '    try {',
    '      const result = await draftQuote(repository, req.body);',
    '      res.status(201).json({ quote: result });',
    '    } catch (err: any) {',
    "      if (err.name === 'ZodError') {",
    '        res.status(400).json({',
    "          error: { code: 'VALIDATION_ERROR', message: err.message }",
    '        });',
    '        return;',
    '      }',
    '      next(err);',
    '    }',
    '  });',
    '',
    '  router.get(\'/:id\', async (req, res, next) => {',
    '    try {',
    '      const quote = await repository.findById(req.params.id);',
    '      if (!quote) {',
    '        res.status(404).json({',
    "          error: { code: 'NOT_FOUND', message: 'Quote not found.' }",
    '        });',
    '        return;',
    '      }',
    '      res.status(200).json({ quote: mapQuoteToResponse(quote) });',
    '    } catch (err) {',
    '      next(err);',
    '    }',
    '  });',
    '',
    '  router.post(\'/:id/send\', async (req, res, next) => {',
    '    try {',
    '      const result = await sendQuote(repository, req.params.id, req.body || {});',
    '      res.status(200).json({ quote: result });',
    '    } catch (err: any) {',
    "      if (err.message === 'QUOTE_NOT_FOUND') {",
    '        res.status(404).json({',
    "          error: { code: 'NOT_FOUND', message: 'Quote not found.' }",
    '        });',
    '        return;',
    '      }',
    "      if (err.message === 'ONLY_DRAFT_CAN_BE_SENT') {",
    '        res.status(409).json({',
    "          error: { code: 'INVALID_STATE_TRANSITION', message: 'Only DRAFT quotes can be sent.' }",
    '        });',
    '        return;',
    '      }',
    '      next(err);',
    '    }',
    '  });',
    '',
    '  return router;',
    '}'
  ].join('\n') + '\n'],

  ['apps/api/test/quotes.test.ts', [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    "import express from 'express';",
    "import request from 'supertest';",
    "import { signToken } from '../src/modules/auth/auth.service';",
    "import { createQuotesRouter } from '../src/modules/quotes/quotes.routes';",
    "import type { QuotesRepository, QuoteRecord } from '../src/modules/quotes/quotes.service';",
    '',
    'function createMemoryRepository(): QuotesRepository {',
    '  const store = new Map<string, QuoteRecord>();',
    '  return {',
    '    async findLatestByReservation(resId: string) {',
    '      const list = [...store.values()].filter((q) => q.reservationId === resId);',
    '      list.sort((a, b) => b.version - a.version);',
    '      return list[0] || null;',
    '    },',
    '    async findById(id: string) {',
    '      return store.get(id) || null;',
    '    },',
    '    async createDraft(rec) {',
    "      const id = '00000000-0000-4000-8000-' + String(store.size + 1).padStart(12, '0');",
    '      const full: QuoteRecord = { ...rec, id, createdAt: new Date() };',
    '      store.set(id, full);',
    '      return full;',
    '    },',
    '    async supersedeOlderDrafts(resId: string, currentId: string) {',
    '      for (const [id, q] of store.entries()) {',
    "        if (q.reservationId === resId && id !== currentId && q.status === 'DRAFT') {",
    "          q.status = 'SUPERSEDED';",
    '        }',
    '      }',
    '    },',
    '    async updateStatus(id: string, status: any, expiresAt?: Date) {',
    '      const q = store.get(id);',
    "      if (!q) throw new Error('Not found');",
    '      q.status = status;',
    '      if (expiresAt) q.expiresAt = expiresAt;',
    '      return q;',
    '    }',
    '  };',
    '}',
    '',
    'function appWithRepo(repo: QuotesRepository) {',
    '  const app = express();',
    '  app.use(express.json());',
    "  app.use('/api/v1/operations/quotes', createQuotesRouter(repo));",
    '  return app;',
    '}',
    '',
    "const coordinatorToken = signToken({ sub: 'coord-1', email: 'c@eventhall.local', role: 'COORDINATOR', fullName: 'Coordinator One' });",
    "const customerToken = signToken({ sub: 'cust-1', email: 'cust@example.com', role: 'CUSTOMER', fullName: 'Alice Cust' });",
    '',
    "test('POST /api/v1/operations/quotes requires authentication', async () => {",
    '  const app = appWithRepo(createMemoryRepository());',
    "  const res = await request(app).post('/api/v1/operations/quotes').send({});",
    '  assert.equal(res.status, 401);',
    '});',
    '',
    "test('POST /api/v1/operations/quotes forbids CUSTOMER role', async () => {",
    '  const app = appWithRepo(createMemoryRepository());',
    "  const res = await request(app)",
    "    .post('/api/v1/operations/quotes')",
    "    .set('Authorization', 'Bearer ' + customerToken)",
    '    .send({});',
    '  assert.equal(res.status, 403);',
    '});',
    '',
    "test('drafting a quote computes server-authoritative line subtotals and deposit', async () => {",
    '  const repo = createMemoryRepository();',
    '  const app = appWithRepo(repo);',
    "  const res = await request(app)",
    "    .post('/api/v1/operations/quotes')",
    "    .set('Authorization', 'Bearer ' + coordinatorToken)",
    '    .send({',
    "      reservationId: '11111111-1111-4111-8111-111111111111',",
    "      currency: 'USD',",
    '      lines: [',
    "        { code: 'HALL', description: 'Main Hall', quantity: 2, unitPriceMinor: 10000 },",
    "        { code: 'AV', description: 'Projector', quantity: 1, unitPriceMinor: 5000 }",
    '      ],',
    "      termsContent: 'Standard event rental terms and conditions apply.',",
    '      depositRatio: 0.25',
    '    });',
    '',
    '  assert.equal(res.status, 201);',
    '  assert.equal(res.body.quote.version, 1);',
    "  assert.equal(res.body.quote.status, 'DRAFT');",
    '  assert.equal(res.body.quote.subtotalMinor, 25000);',
    '  assert.equal(res.body.quote.depositRequiredMinor, 6250);',
    '});',
    '',
    "test('drafting subsequent quote increments version and supersedes previous draft', async () => {",
    '  const repo = createMemoryRepository();',
    '  const app = appWithRepo(repo);',
    "  const reservationId = '22222222-2222-4222-8222-222222222222';",
    '  const payload = {',
    '    reservationId,',
    "    currency: 'USD',",
    "    lines: [{ code: 'HALL', description: 'Hall', quantity: 1, unitPriceMinor: 10000 }],",
    "    termsContent: 'Standard terms.'",
    '  };',
    '',
    "  const first = await request(app).post('/api/v1/operations/quotes').set('Authorization', 'Bearer ' + coordinatorToken).send(payload);",
    '  assert.equal(first.body.quote.version, 1);',
    '',
    "  const second = await request(app).post('/api/v1/operations/quotes').set('Authorization', 'Bearer ' + coordinatorToken).send(payload);",
    '  assert.equal(second.body.quote.version, 2);',
    '',
    '  const oldRecord = await repo.findById(first.body.quote.id);',
    "  assert.equal(oldRecord?.status, 'SUPERSEDED');",
    '});',
    '',
    "test('sending a draft transitions status to SENT and sets expiresAt', async () => {",
    '  const repo = createMemoryRepository();',
    '  const app = appWithRepo(repo);',
    "  const draft = await request(app)",
    "    .post('/api/v1/operations/quotes')",
    "    .set('Authorization', 'Bearer ' + coordinatorToken)",
    '    .send({',
    "      reservationId: '33333333-3333-4333-8333-333333333333',",
    "      currency: 'USD',",
    "      lines: [{ code: 'ROOM', description: 'Room A', quantity: 1, unitPriceMinor: 20000 }],",
    "      termsContent: 'Terms content.'",
    '    });',
    '',
    "  const sent = await request(app)",
    "    .post('/api/v1/operations/quotes/' + draft.body.quote.id + '/send')",
    "    .set('Authorization', 'Bearer ' + coordinatorToken)",
    '    .send({ expiryHours: 48 });',
    '',
    '  assert.equal(sent.status, 200);',
    "  assert.equal(sent.body.quote.status, 'SENT');",
    '  assert.ok(sent.body.quote.expiresAt);',
    '});',
    '',
    "test('cannot re-send a quote that is not DRAFT', async () => {",
    '  const repo = createMemoryRepository();',
    '  const app = appWithRepo(repo);',
    "  const draft = await request(app)",
    "    .post('/api/v1/operations/quotes')",
    "    .set('Authorization', 'Bearer ' + coordinatorToken)",
    '    .send({',
    "      reservationId: '44444444-4444-4444-8444-444444444444',",
    "      currency: 'USD',",
    "      lines: [{ code: 'ROOM', description: 'Room B', quantity: 1, unitPriceMinor: 15000 }],",
    "      termsContent: 'Terms.'",
    '    });',
    '',
    "  await request(app).post('/api/v1/operations/quotes/' + draft.body.quote.id + '/send').set('Authorization', 'Bearer ' + coordinatorToken).send({});",
    "  const res2 = await request(app).post('/api/v1/operations/quotes/' + draft.body.quote.id + '/send').set('Authorization', 'Bearer ' + coordinatorToken).send({});",
    '  assert.equal(res2.status, 409);',
    "  assert.equal(res2.body.error.code, 'INVALID_STATE_TRANSITION');",
    '});',
    '',
    "test('GET /api/v1/operations/quotes/:id returns 404 for non-existent quote', async () => {",
    '  const app = appWithRepo(createMemoryRepository());',
    "  const res = await request(app)",
    "    .get('/api/v1/operations/quotes/00000000-0000-0000-0000-000000000000')",
    "    .set('Authorization', 'Bearer ' + coordinatorToken);",
    '  assert.equal(res.status, 404);',
    '});'
  ].join('\n') + '\n']
]);

const patches = new Map([
  ['packages/shared-types/src/index.ts', (text) => {
    if (/from\s*['"]\.\/quote-lifecycle['"]/.test(text)) {
      return text;
    }
    const nl = text.includes('\r\n') ? '\r\n' : '\n';
    return text.trimEnd() + nl + "export * from './quote-lifecycle';" + nl;
  }],

  ['apps/api/src/app.ts', (text) => {
    if (text.includes('operationsQuotesRouter')) {
      return text;
    }
    const nl = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);

    let lastImport = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].startsWith('import ')) lastImport = i;
    }
    if (lastImport < 0) {
      throw new Error('Could not patch apps/api/src/app.ts: no import lines found.');
    }

    lines.splice(
      lastImport + 1,
      0,
      "import { createQuotesRouter } from './modules/quotes/quotes.routes';",
      "import { prisma } from '@eventhall/database';"
    );

    const notFoundIndex = lines.findIndex(
      (line) => line.includes('notFoundHandler') && line.includes('app.use')
    );
    if (notFoundIndex < 0) {
      throw new Error('Could not patch apps/api/src/app.ts: notFoundHandler not found.');
    }

    const routerMount = [
      "// Default production repository wired to Prisma",
      "const defaultQuotesRepo = {",
      "  async findLatestByReservation(resId: string) {",
      "    const row = await (prisma as any).quote.findFirst({",
      "      where: { reservationId: resId },",
      "      orderBy: { version: 'desc' }",
      "    });",
      "    if (!row) return null;",
      "    return {",
      "      id: row.id,",
      "      reservationId: row.reservationId,",
      "      version: row.version,",
      "      status: row.status,",
      "      currency: 'USD',",
      "      lines: (row.lineItemsJson as any)?.lines || [],",
      "      subtotalMinor: row.totalCents,",
      "      depositRequiredMinor: row.depositCents,",
      "      termsContent: row.termsContent,",
      "      expiresAt: row.expiresAt,",
      "      acceptedAt: row.acceptedAt,",
      "      createdAt: row.createdAt",
      "    };",
      "  },",
      "  async findById(id: string) {",
      "    const row = await (prisma as any).quote.findUnique({ where: { id } });",
      "    if (!row) return null;",
      "    return {",
      "      id: row.id,",
      "      reservationId: row.reservationId,",
      "      version: row.version,",
      "      status: row.status,",
      "      currency: 'USD',",
      "      lines: (row.lineItemsJson as any)?.lines || [],",
      "      subtotalMinor: row.totalCents,",
      "      depositRequiredMinor: row.depositCents,",
      "      termsContent: row.termsContent,",
      "      expiresAt: row.expiresAt,",
      "      acceptedAt: row.acceptedAt,",
      "      createdAt: row.createdAt",
      "    };",
      "  },",
      "  async createDraft(rec: any) {",
      "    const created = await (prisma as any).quote.create({",
      "      data: {",
      "        reservationId: rec.reservationId,",
      "        version: rec.version,",
      "        status: rec.status,",
      "        totalCents: rec.subtotalMinor,",
      "        depositCents: rec.depositRequiredMinor,",
      "        lineItemsJson: { lines: rec.lines },",
      "        termsContent: rec.termsContent,",
      "        expiresAt: rec.expiresAt,",
      "        acceptedAt: rec.acceptedAt",
      "      }",
      "    });",
      "    return {",
      "      ...rec,",
      "      id: created.id,",
      "      createdAt: created.createdAt",
      "    };",
      "  },",
      "  async supersedeOlderDrafts(resId: string, currentId: string) {",
      "    await (prisma as any).quote.updateMany({",
      "      where: { reservationId: resId, id: { not: currentId }, status: 'DRAFT' },",
      "      data: { status: 'SUPERSEDED' }",
      "    });",
      "  },",
      "  async updateStatus(id: string, status: any, expiresAt?: Date) {",
      "    const updated = await (prisma as any).quote.update({",
      "      where: { id },",
      "      data: { status, expiresAt }",
      "    });",
      "    return {",
      "      id: updated.id,",
      "      reservationId: updated.reservationId,",
      "      version: updated.version,",
      "      status: updated.status,",
      "      currency: 'USD',",
      "      lines: (updated.lineItemsJson as any)?.lines || [],",
      "      subtotalMinor: updated.totalCents,",
      "      depositRequiredMinor: updated.depositCents,",
      "      termsContent: updated.termsContent,",
      "      expiresAt: updated.expiresAt,",
      "      acceptedAt: updated.acceptedAt,",
      "      createdAt: updated.createdAt",
      "    };",
      "  }",
      "};",
      "app.use('/api/v1/operations/quotes', createQuotesRouter(defaultQuotesRepo));"
    ];

    lines.splice(notFoundIndex, 0, ...routerMount);
    return lines.join(nl);
  }],

  ['apps/api/package.json', (text) => {
    const pkg = JSON.parse(text);
    if (typeof pkg.scripts?.test !== 'string') {
      throw new Error('apps/api/package.json has no test script.');
    }
    if (pkg.scripts.test.includes('test/quotes.test.ts')) {
      return text;
    }
    const expression = /("test"\s*:\s*)("(?:\\.|[^"\\])*")/g;
    let match;
    let matches = 0;
    let changed = text;
    while ((match = expression.exec(text)) !== null) {
      if (JSON.parse(match[2]) !== pkg.scripts.test) continue;
      matches += 1;
      changed = text.slice(0, match.index) + match[1] +
        JSON.stringify(pkg.scripts.test + ' test/quotes.test.ts') +
        text.slice(match.index + match[0].length);
    }
    if (matches !== 1) throw new Error('Could not uniquely locate API test script in package.json.');
    JSON.parse(changed);
    return changed;
  }]
]);

function safeTarget(relativePath) {
  if (path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath) ||
      relativePath.split(/[\\/]+/).some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Unsafe path: ' + relativePath);
  }
  const target = path.resolve(root, relativePath);
  const rel = path.relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error('Path escapes project root: ' + relativePath);
  }
  return target;
}

function backupPath(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) candidate = target + '.bak-' + stamp + '-' + suffix++;
  return candidate;
}

function main() {
  const targets = [...files.keys(), ...patches.keys()];
  const located = targets.map((name) => [name, safeTarget(name)]);
  console.log('EventHall Batch 12 targets:');
  for (const [name, target] of located) {
    console.log('  ' + name + ' — ' + (files.has(name) ? (fs.existsSync(target) ? 'exists' : 'create') : 'modify'));
    if (fs.existsSync(target)) {
      const stat = fs.lstatSync(target);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error('Target is not a regular file: ' + name);
      }
    } else if (patches.has(name)) {
      throw new Error('Required file missing for patch: ' + name);
    }
  }

  const conflicts = located.filter(([name, target]) => files.has(name) && fs.existsSync(target));
  if (conflicts.length && !force) {
    throw new Error('Refusing to overwrite existing batch files without --force: ' + conflicts.map(([name]) => name).join(', '));
  }

  if (!force) {
    throw new Error('This batch modifies existing files. Re-run with --force to back them up first. Nothing written.');
  }

  const updated = [...patches].map(([name, patch]) => [name, patch(fs.readFileSync(safeTarget(name), 'utf8'))]);

  if (dryRun) {
    console.log('[DRY RUN] No files written. Files will be backed up on apply.');
    return;
  }

  for (const name of patches.keys()) {
    const target = safeTarget(name);
    const backup = backupPath(target);
    fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
    console.log('Backup: ' + path.relative(root, backup));
  }

  for (const [name, target] of conflicts) {
    const backup = backupPath(target);
    fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
    console.log('Backup (existing target): ' + path.relative(root, backup));
  }

  for (const [name, content] of files) {
    const target = safeTarget(name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'w' });
    console.log('Wrote: ' + name);
  }

  for (const [name, content] of updated) {
    fs.writeFileSync(safeTarget(name), content, { encoding: 'utf8' });
    console.log('Updated: ' + name);
  }

  console.log('Batch 12 written successfully.');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}