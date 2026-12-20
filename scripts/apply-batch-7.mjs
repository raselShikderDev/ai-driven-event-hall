#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknownArgs = args.filter((arg) => arg !== '--dry-run' && arg !== '--force');
if (unknownArgs.length > 0) {
  console.error('Unknown argument(s): ' + unknownArgs.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
if (!fs.existsSync(path.join(root, 'apps', 'api', 'src', 'app.ts'))) {
  console.error('Run this from the EventHall project root. apps/api/src/app.ts was not found.');
  process.exit(1);
}

function lines(items) {
  return items.join('\n') + '\n';
}

const manifest = new Map([
  [
    'packages/shared-types/src/operations-inquiries.ts',
    lines([
      "import { z } from 'zod';",
      '',
      "export const StaffInquiryStatusSchema = z.enum(['new', 'reviewing', 'quoted', 'converted', 'closed']);",
      '',
      'export const StaffInquirySummarySchema = z.object({',
      '  id: z.string().uuid(),',
      '  reference: z.string().min(1),',
      '  status: StaffInquiryStatusSchema,',
      '  eventType: z.string().min(1),',
      '  preferredStart: z.string().datetime({ offset: true }),',
      '  preferredEnd: z.string().datetime({ offset: true }),',
      '  guestCount: z.number().int().positive(),',
      '  spaceSlug: z.string().min(1).nullable(),',
      '  contactName: z.string().min(1),',
      '  availability: z.string().min(1),',
      '  createdAt: z.string().datetime({ offset: true })',
      '}).strict();',
      '',
      'export const StaffInquiryListResponseSchema = z.object({',
      '  inquiries: z.array(StaffInquirySummarySchema)',
      '}).strict();',
      '',
      'export const StaffInquiryDetailSchema = StaffInquirySummarySchema.extend({',
      '  contactEmail: z.string().email(),',
      '  contactPhone: z.string().min(1).nullable(),',
      '  eventDescription: z.string().min(1),',
      '  termsAccepted: z.boolean(),',
      '  marketingConsent: z.boolean(),',
      '  updatedAt: z.string().datetime({ offset: true })',
      '}).strict();',
      '',
      'export const StaffInquiryStatusBodySchema = z.object({',
      "  status: z.enum(['reviewing', 'closed'])",
      '}).strict();',
      '',
      'export type StaffInquiryStatus = z.infer<typeof StaffInquiryStatusSchema>;',
      'export type StaffInquirySummary = z.infer<typeof StaffInquirySummarySchema>;',
      'export type StaffInquiryDetail = z.infer<typeof StaffInquiryDetailSchema>;',
      'export type StaffInquiryStatusBody = z.infer<typeof StaffInquiryStatusBodySchema>;'
    ])
  ],
  [
    'apps/api/src/services/operations-inquiries.service.ts',
    lines([
      "import { prisma } from '@eventhall/database';",
      'import type { StaffInquiryStatus, StaffInquiryStatusBody } from \'@eventhall/shared-types\';',
      '',
      '// Staff review only. This module must not create a hold, reservation, quote, or payment.',
      '',
      'export interface InquiryRow {',
      '  id: string;',
      '  reference: string;',
      '  status: StaffInquiryStatus;',
      '  eventType: string;',
      '  preferredStart: Date;',
      '  preferredEnd: Date;',
      '  guestCount: number;',
      '  spaceSlug: string | null;',
      '  contactName: string;',
      '  contactEmail: string;',
      '  contactPhone: string | null;',
      '  eventDescription: string;',
      '  termsAccepted: boolean;',
      '  marketingConsent: boolean;',
      '  availability: string;',
      '  createdAt: Date;',
      '  updatedAt: Date;',
      '}',
      '',
      'export interface InquiryListFilter {',
      '  status?: StaffInquiryStatus;',
      '  limit: number;',
      '}',
      '',
      'export interface OperationsInquiryRepository {',
      '  list(filter: InquiryListFilter): Promise<InquiryRow[]>;',
      '  findById(id: string): Promise<InquiryRow | null>;',
      '  updateStatus(id: string, status: StaffInquiryStatus): Promise<InquiryRow | null>;',
      '}',
      '',
      'export type StatusDecision = \'noop\' | \'apply\' | \'reject\';',
      '',
      'export function nextInquiryStatus(',
      '  current: StaffInquiryStatus,',
      '  requested: StaffInquiryStatusBody[\'status\']',
      '): StatusDecision {',
      '  if (current === requested) return \'noop\';',
      '  if (current === \'new\' && (requested === \'reviewing\' || requested === \'closed\')) return \'apply\';',
      '  if (current === \'reviewing\' && requested === \'closed\') return \'apply\';',
      '  return \'reject\';',
      '}',
      '',
      'export async function listStaffInquiries(',
      '  repository: OperationsInquiryRepository,',
      '  filter: InquiryListFilter',
      '): Promise<InquiryRow[]> {',
      '  return repository.list(filter);',
      '}',
      '',
      'export async function getStaffInquiry(',
      '  repository: OperationsInquiryRepository,',
      '  id: string',
      '): Promise<InquiryRow | null> {',
      '  return repository.findById(id);',
      '}',
      '',
      'export async function changeStaffInquiryStatus(',
      '  repository: OperationsInquiryRepository,',
      '  id: string,',
      '  requested: StaffInquiryStatusBody[\'status\']',
      '): Promise<',
      '  | { kind: \'not_found\' }',
      '  | { kind: \'conflict\' }',
      '  | { kind: \'ok\'; inquiry: InquiryRow }',
      '> {',
      '  const current = await repository.findById(id);',
      '  if (!current) return { kind: \'not_found\' };',
      '  const decision = nextInquiryStatus(current.status, requested);',
      '  if (decision === \'reject\') return { kind: \'conflict\' };',
      '  if (decision === \'noop\') return { kind: \'ok\', inquiry: current };',
      '  const updated = await repository.updateStatus(id, requested);',
      '  if (!updated) return { kind: \'not_found\' };',
      '  return { kind: \'ok\', inquiry: updated };',
      '}',
      '',
      'type InquiryDelegate = {',
      '  findMany(args: unknown): Promise<InquiryRow[]>;',
      '  findUnique(args: unknown): Promise<InquiryRow | null>;',
      '  update(args: unknown): Promise<InquiryRow>;',
      '};',
      '',
      'type DatabaseClient = { inquiry: InquiryDelegate };',
      'const db = prisma as unknown as DatabaseClient;',
      '',
      'const INQUIRY_SELECT = {',
      '  id: true,',
      '  reference: true,',
      '  status: true,',
      '  eventType: true,',
      '  preferredStart: true,',
      '  preferredEnd: true,',
      '  guestCount: true,',
      '  spaceSlug: true,',
      '  contactName: true,',
      '  contactEmail: true,',
      '  contactPhone: true,',
      '  eventDescription: true,',
      '  termsAccepted: true,',
      '  marketingConsent: true,',
      '  availability: true,',
      '  createdAt: true,',
      '  updatedAt: true',
      '} as const;',
      '',
      'function asDate(value: Date | string): Date {',
      '  return value instanceof Date ? value : new Date(value);',
      '}',
      '',
      'function mapRow(row: InquiryRow): InquiryRow {',
      '  return {',
      '    id: row.id,',
      '    reference: row.reference,',
      '    status: row.status,',
      '    eventType: row.eventType,',
      '    preferredStart: asDate(row.preferredStart),',
      '    preferredEnd: asDate(row.preferredEnd),',
      '    guestCount: row.guestCount,',
      '    spaceSlug: row.spaceSlug,',
      '    contactName: row.contactName,',
      '    contactEmail: row.contactEmail,',
      '    contactPhone: row.contactPhone,',
      '    eventDescription: row.eventDescription,',
      '    termsAccepted: row.termsAccepted,',
      '    marketingConsent: row.marketingConsent,',
      '    availability: row.availability,',
      '    createdAt: asDate(row.createdAt),',
      '    updatedAt: asDate(row.updatedAt)',
      '  };',
      '}',
      '',
      'export const prismaOperationsInquiryRepository: OperationsInquiryRepository = {',
      '  async list(filter) {',
      '    const rows = await db.inquiry.findMany({',
      '      where: filter.status ? { status: filter.status } : undefined,',
      '      orderBy: { createdAt: \'desc\' },',
      '      take: filter.limit,',
      '      select: INQUIRY_SELECT',
      '    });',
      '    return rows.map(mapRow);',
      '  },',
      '  async findById(id) {',
      '    const row = await db.inquiry.findUnique({ where: { id }, select: INQUIRY_SELECT });',
      '    return row ? mapRow(row) : null;',
      '  },',
      '  async updateStatus(id, status) {',
      '    try {',
      '      const row = await db.inquiry.update({',
      '        where: { id },',
      '        data: { status },',
      '        select: INQUIRY_SELECT',
      '      });',
      '      return mapRow(row);',
      '    } catch (error) {',
      '      const code = (error as { code?: string } | null)?.code;',
      '      if (code === \'P2025\') return null;',
      '      throw error;',
      '    }',
      '  }',
      '};'
    ])
  ],
  [
    'apps/api/src/routes/operations-inquiries.ts',
    lines([
      "import { Router } from 'express';",
      'import { z } from \'zod\';',
      'import {',
      '  StaffInquiryDetailSchema,',
      '  StaffInquiryListResponseSchema,',
      '  StaffInquiryStatusBodySchema,',
      '  StaffInquiryStatusSchema',
      '} from \'@eventhall/shared-types\';',
      'import type { UserRole } from \'@eventhall/shared-types\';',
      'import { requireAuth, requireRole } from \'../middleware/auth\';',
      'import {',
      '  changeStaffInquiryStatus,',
      '  getStaffInquiry,',
      '  listStaffInquiries,',
      '  prismaOperationsInquiryRepository,',
      '  type InquiryRow,',
      '  type OperationsInquiryRepository',
      '} from \'../services/operations-inquiries.service\';',
      '',
      'const REVIEW_ROLES: UserRole[] = [\'SUPER_ADMIN\', \'VENUE_MANAGER\', \'COORDINATOR\', \'ADMIN\'];',
      'const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;',
      '',
      'function errorBody(code: string, message: string) {',
      '  return { error: { code, message } };',
      '}',
      '',
      'function firstQuery(value: unknown): unknown {',
      '  return Array.isArray(value) ? value[0] : value;',
      '}',
      '',
      'function readLimit(value: unknown): number | null {',
      '  if (value === undefined) return 20;',
      '  if (typeof value !== \'string\' || !/^[0-9]+$/.test(value)) return null;',
      '  const limit = Number(value);',
      '  if (limit < 1 || limit > 50) return null;',
      '  return limit;',
      '}',
      '',
      'function readId(value: unknown): string | null {',
      '  const raw = Array.isArray(value) ? value[0] : value;',
      '  if (typeof raw !== \'string\' || !ID_PATTERN.test(raw)) return null;',
      '  return raw;',
      '}',
      '',
      'function summary(row: InquiryRow) {',
      '  return {',
      '    id: row.id,',
      '    reference: row.reference,',
      '    status: row.status,',
      '    eventType: row.eventType,',
      '    preferredStart: row.preferredStart.toISOString(),',
      '    preferredEnd: row.preferredEnd.toISOString(),',
      '    guestCount: row.guestCount,',
      '    spaceSlug: row.spaceSlug,',
      '    contactName: row.contactName,',
      '    availability: row.availability,',
      '    createdAt: row.createdAt.toISOString()',
      '  };',
      '}',
      '',
      'function detail(row: InquiryRow) {',
      '  return {',
      '    ...summary(row),',
      '    contactEmail: row.contactEmail,',
      '    contactPhone: row.contactPhone,',
      '    eventDescription: row.eventDescription,',
      '    termsAccepted: row.termsAccepted,',
      '    marketingConsent: row.marketingConsent,',
      '    updatedAt: row.updatedAt.toISOString()',
      '  };',
      '}',
      '',
      'export function createOperationsInquiriesRouter(',
      '  repository: OperationsInquiryRepository = prismaOperationsInquiryRepository',
      '): Router {',
      '  const router = Router();',
      '  router.use(requireAuth);',
      '  router.use(requireRole(REVIEW_ROLES));',
      '',
      '  router.get(\'/\', async (request, response, next) => {',
      '    try {',
      '      const limit = readLimit(firstQuery(request.query.limit));',
      '      if (limit === null) {',
      '        response.status(400).json(errorBody(\'VALIDATION_ERROR\', \'limit must be a whole number from 1 to 50.\'));',
      '        return;',
      '      }',
      '      const statusRaw = firstQuery(request.query.status);',
      '      let status;',
      '      if (statusRaw !== undefined) {',
      '        const parsed = StaffInquiryStatusSchema.safeParse(statusRaw);',
      '        if (!parsed.success) {',
      '          response.status(400).json(errorBody(\'VALIDATION_ERROR\', \'status filter is not valid.\'));',
      '          return;',
      '        }',
      '        status = parsed.data;',
      '      }',
      '      const rows = await listStaffInquiries(repository, { status, limit });',
      '      response.status(200).json(StaffInquiryListResponseSchema.parse({',
      '        inquiries: rows.map(summary)',
      '      }));',
      '    } catch (error) {',
      '      next(error);',
      '    }',
      '  });',
      '',
      '  router.post(\'/:id/status\', async (request, response, next) => {',
      '    try {',
      '      const id = readId(request.params.id);',
      '      if (!id) {',
      '        response.status(400).json(errorBody(\'VALIDATION_ERROR\', \'A valid inquiry id is required.\'));',
      '        return;',
      '      }',
      '      const parsed = StaffInquiryStatusBodySchema.safeParse(request.body);',
      '      if (!parsed.success) {',
      '        response.status(400).json(errorBody(\'VALIDATION_ERROR\', \'status must be reviewing or closed.\'));',
      '        return;',
      '      }',
      '      const result = await changeStaffInquiryStatus(repository, id, parsed.data.status);',
      '      if (result.kind === \'not_found\') {',
      '        response.status(404).json(errorBody(\'NOT_FOUND\', \'That inquiry was not found.\'));',
      '        return;',
      '      }',
      '      if (result.kind === \'conflict\') {',
      '        response.status(409).json(errorBody(\'CONFLICT\', \'That status change is not allowed from the current inquiry status.\'));',
      '        return;',
      '      }',
      '      response.status(200).json(StaffInquiryDetailSchema.parse(detail(result.inquiry)));',
      '    } catch (error) {',
      '      next(error);',
      '    }',
      '  });',
      '',
      '  router.get(\'/:id\', async (request, response, next) => {',
      '    try {',
      '      const id = readId(request.params.id);',
      '      if (!id) {',
      '        response.status(400).json(errorBody(\'VALIDATION_ERROR\', \'A valid inquiry id is required.\'));',
      '        return;',
      '      }',
      '      const row = await getStaffInquiry(repository, id);',
      '      if (!row) {',
      '        response.status(404).json(errorBody(\'NOT_FOUND\', \'That inquiry was not found.\'));',
      '        return;',
      '      }',
      '      response.status(200).json(StaffInquiryDetailSchema.parse(detail(row)));',
      '    } catch (error) {',
      '      next(error);',
      '    }',
      '  });',
      '',
      '  return router;',
      '}',
      '',
      'export const operationsInquiriesRouter = createOperationsInquiriesRouter();',
      '',
      'void z;'
    ])
  ],
  [
    'apps/api/test/operations-inquiries.test.ts',
    lines([
      "import assert from 'node:assert/strict';",
      "import test from 'node:test';",
      "import express from 'express';",
      "import request from 'supertest';",
      "import { createOperationsInquiriesRouter } from '../src/routes/operations-inquiries';",
      "import { signToken } from '../src/services/token';",
      'import type { InquiryRow, OperationsInquiryRepository } from \'../src/services/operations-inquiries.service\';',
      '',
      'const coordinatorToken = signToken({',
      '  sub: \'b0000000-0000-4000-8000-000000000002\',',
      '  email: \'coordinator@eventhall.local\',',
      '  role: \'COORDINATOR\',',
      '  fullName: \'Venue Coordinator\'',
      '});',
      '',
      'const managerToken = signToken({',
      '  sub: \'c0000000-0000-4000-8000-000000000003\',',
      '  email: \'manager@eventhall.local\',',
      '  role: \'VENUE_MANAGER\',',
      '  fullName: \'Venue Manager\'',
      '});',
      '',
      'const customerToken = signToken({',
      '  sub: \'d0000000-0000-4000-8000-000000000004\',',
      '  email: \'guest@example.com\',',
      '  role: \'CUSTOMER\',',
      '  fullName: \'Guest Customer\'',
      '});',
      '',
      'function row(overrides: Partial<InquiryRow> = {}): InquiryRow {',
      '  return {',
      '    id: \'11111111-1111-4111-8111-111111111111\',',
      '    reference: \'INQ-1001\',',
      '    status: \'new\',',
      '    eventType: \'wedding\',',
      '    preferredStart: new Date(\'2026-06-01T10:00:00.000Z\'),',
      '    preferredEnd: new Date(\'2026-06-01T16:00:00.000Z\'),',
      '    guestCount: 80,',
      '    spaceSlug: \'grand-hall\',',
      '    contactName: \'Amina Khan\',',
      '    contactEmail: \'amina@example.com\',',
      '    contactPhone: null,',
      '    eventDescription: \'Family dinner and reception\',',
      '    termsAccepted: true,',
      '    marketingConsent: false,',
      '    availability: \'overlap\',',
      '    createdAt: new Date(\'2026-05-01T09:00:00.000Z\'),',
      '    updatedAt: new Date(\'2026-05-01T09:00:00.000Z\'),',
      '    ...overrides',
      '  };',
      '}',
      '',
      'function memoryRepo(seed: InquiryRow[]): OperationsInquiryRepository & { writes: number } {',
      '  const data = seed.map((item) => ({ ...item }));',
      '  const repo = {',
      '    writes: 0,',
      '    async list(filter: { status?: InquiryRow[\'status\']; limit: number }) {',
      '      return data',
      '        .filter((item) => !filter.status || item.status === filter.status)',
      '        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())',
      '        .slice(0, filter.limit);',
      '    },',
      '    async findById(id: string) {',
      '      return data.find((item) => item.id === id) ?? null;',
      '    },',
      '    async updateStatus(id: string, status: InquiryRow[\'status\']) {',
      '      const item = data.find((entry) => entry.id === id);',
      '      if (!item) return null;',
      '      repo.writes += 1;',
      '      item.status = status;',
      '      item.updatedAt = new Date(\'2026-05-02T00:00:00.000Z\');',
      '      return item;',
      '    }',
      '  };',
      '  return repo;',
      '}',
      '',
      'function appFor(repository: OperationsInquiryRepository) {',
      '  const app = express();',
      '  app.use(express.json());',
      '  app.use(\'/api/v1/operations/inquiries\', createOperationsInquiriesRouter(repository));',
      '  return app;',
      '}',
      '',
      'test(\'operations inquiries reject a missing token with 401\', async () => {',
      '  const app = appFor(memoryRepo([row()]));',
      '  const list = await request(app).get(\'/api/v1/operations/inquiries\');',
      '  assert.equal(list.status, 401);',
      '  assert.equal(list.body.error.code, \'UNAUTHORIZED\');',
      '  const change = await request(app)',
      '    .post(\'/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status\')',
      '    .send({ status: \'reviewing\' });',
      '  assert.equal(change.status, 401);',
      '});',
      '',
      'test(\'a customer cannot review inquiries\', async () => {',
      '  const app = appFor(memoryRepo([row()]));',
      '  const list = await request(app)',
      '    .get(\'/api/v1/operations/inquiries\')',
      '    .set(\'Authorization\', \'Bearer \' + customerToken);',
      '  assert.equal(list.status, 403);',
      '  assert.equal(list.body.error.code, \'FORBIDDEN\');',
      '  const change = await request(app)',
      '    .post(\'/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status\')',
      '    .set(\'Authorization\', \'Bearer \' + customerToken)',
      '    .send({ status: \'reviewing\' });',
      '  assert.equal(change.status, 403);',
      '});',
      '',
      'test(\'a coordinator list hides contact email and honors the status filter\', async () => {',
      '  const app = appFor(memoryRepo([',
      '    row(),',
      '    row({',
      '      id: \'22222222-2222-4222-8222-222222222222\',',
      '      reference: \'INQ-1002\',',
      '      status: \'reviewing\',',
      '      createdAt: new Date(\'2026-05-03T09:00:00.000Z\')',
      '    })',
      '  ]));',
      '  const response = await request(app)',
      '    .get(\'/api/v1/operations/inquiries?status=new&limit=10\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken);',
      '  assert.equal(response.status, 200);',
      '  assert.equal(response.body.inquiries.length, 1);',
      '  assert.equal(response.body.inquiries[0].reference, \'INQ-1001\');',
      '  assert.equal(Object.hasOwn(response.body.inquiries[0], \'contactEmail\'), false);',
      '  assert.equal(Object.hasOwn(response.body.inquiries[0], \'eventDescription\'), false);',
      '  const badLimit = await request(app)',
      '    .get(\'/api/v1/operations/inquiries?limit=0\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken);',
      '  assert.equal(badLimit.status, 400);',
      '  assert.equal(badLimit.body.error.code, \'VALIDATION_ERROR\');',
      '});',
      '',
      'test(\'inquiry detail is staff-only and a missing id is not a booking\', async () => {',
      '  const app = appFor(memoryRepo([row()]));',
      '  const response = await request(app)',
      '    .get(\'/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken);',
      '  assert.equal(response.status, 200);',
      '  assert.equal(response.body.contactEmail, \'amina@example.com\');',
      '  assert.equal(Object.hasOwn(response.body, \'idempotencyKey\'), false);',
      '  assert.equal(Object.hasOwn(response.body, \'reservationId\'), false);',
      '  const missing = await request(app)',
      '    .get(\'/api/v1/operations/inquiries/33333333-3333-4333-8333-333333333333\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken);',
      '  assert.equal(missing.status, 404);',
      '  assert.equal(missing.body.error.code, \'NOT_FOUND\');',
      '  const badId = await request(app)',
      '    .get(\'/api/v1/operations/inquiries/not-an-id\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken);',
      '  assert.equal(badId.status, 400);',
      '});',
      '',
      'test(\'allowed review transitions do not reserve a date\', async () => {',
      '  const repo = memoryRepo([',
      '    row(),',
      '    row({ id: \'22222222-2222-4222-8222-222222222222\', reference: \'INQ-1002\' })',
      '  ]);',
      '  const app = appFor(repo);',
      '  const reviewing = await request(app)',
      '    .post(\'/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken)',
      '    .send({ status: \'reviewing\' });',
      '  assert.equal(reviewing.status, 200);',
      '  assert.equal(reviewing.body.status, \'reviewing\');',
      '  assert.equal(Object.hasOwn(reviewing.body, \'reservationId\'), false);',
      '  assert.equal(Object.hasOwn(reviewing.body, \'holdId\'), false);',
      '  assert.equal(Object.hasOwn(reviewing.body, \'paymentId\'), false);',
      '  const repeat = await request(app)',
      '    .post(\'/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken)',
      '    .send({ status: \'reviewing\' });',
      '  assert.equal(repeat.status, 200);',
      '  assert.equal(repo.writes, 1);',
      '  const closed = await request(app)',
      '    .post(\'/api/v1/operations/inquiries/22222222-2222-4222-8222-222222222222/status\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken)',
      '    .send({ status: \'closed\' });',
      '  assert.equal(closed.status, 200);',
      '  assert.equal(closed.body.status, \'closed\');',
      '});',
      '',
      'test(\'a closed inquiry cannot be reopened in this batch\', async () => {',
      '  const app = appFor(memoryRepo([row({ status: \'closed\' })]));',
      '  const response = await request(app)',
      '    .post(\'/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken)',
      '    .send({ status: \'reviewing\' });',
      '  assert.equal(response.status, 409);',
      '  assert.equal(response.body.error.code, \'CONFLICT\');',
      '});',
      '',
      'test(\'quoted is not a staff status body in this batch\', async () => {',
      '  const app = appFor(memoryRepo([row()]));',
      '  const response = await request(app)',
      '    .post(\'/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status\')',
      '    .set(\'Authorization\', \'Bearer \' + coordinatorToken)',
      '    .send({ status: \'quoted\' });',
      '  assert.equal(response.status, 400);',
      '  assert.equal(response.body.error.code, \'VALIDATION_ERROR\');',
      '});',
      '',
      'test(\'a venue manager can list the inquiry queue\', async () => {',
      '  const app = appFor(memoryRepo([row()]));',
      '  const response = await request(app)',
      '    .get(\'/api/v1/operations/inquiries\')',
      '    .set(\'Authorization\', \'Bearer \' + managerToken);',
      '  assert.equal(response.status, 200);',
      '  assert.equal(response.body.inquiries.length, 1);',
      '});'
    ])
  ]
]);

function resolveTarget(relativePath) {
  if (!relativePath || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw new Error('Invalid or absolute manifest path: ' + relativePath);
  }
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Traversal or ambiguous manifest path: ' + relativePath);
  }
  const target = path.resolve(root, ...parts);
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Target escapes project root: ' + relativePath);
  }
  return target;
}

function backupName(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = target + '.bak-' + stamp + '-' + String(suffix);
    suffix += 1;
  }
  return candidate;
}

function newline(text) {
  return text.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
}

function patchIndex(text) {
  if (text.indexOf("from './operations-inquiries'") >= 0) return text;
  if (text.indexOf('from "./operations-inquiries"') >= 0) return text;
  const nl = newline(text);
  return text.replace(/\s*$/, '') + nl + "export * from './operations-inquiries';" + nl;
}

function patchApp(text) {
  if (text.indexOf('operationsInquiriesRouter') >= 0) return text;
  const nl = newline(text);
  const fileLines = text.split(/\r?\n/);
  let lastImport = -1;
  for (let i = 0; i < fileLines.length; i += 1) {
    if (fileLines[i].indexOf('import ') === 0) lastImport = i;
  }
  if (lastImport < 0) throw new Error('Could not patch apps/api/src/app.ts: no import lines found.');
  fileLines.splice(lastImport + 1, 0, "import { operationsInquiriesRouter } from './routes/operations-inquiries';");
  let notFoundIndex = -1;
  for (let i = 0; i < fileLines.length; i += 1) {
    if (fileLines[i].indexOf('notFoundHandler') >= 0 && fileLines[i].indexOf('app.use') >= 0) notFoundIndex = i;
  }
  if (notFoundIndex < 0) throw new Error('Could not patch apps/api/src/app.ts: notFoundHandler mount not found.');
  fileLines.splice(notFoundIndex, 0, "app.use('/api/v1/operations/inquiries', operationsInquiriesRouter);");
  return fileLines.join(nl);
}

function patchPackage(text) {
  const pkg = JSON.parse(text);
  if (!pkg.scripts || typeof pkg.scripts.test !== 'string') {
    throw new Error('apps/api/package.json has no test script.');
  }
  if (pkg.scripts.test.indexOf('test/operations-inquiries.test.ts') < 0) {
    pkg.scripts.test = pkg.scripts.test + ' test/operations-inquiries.test.ts';
  }
  return JSON.stringify(pkg, null, 2) + '\n';
}

function main() {
  const created = [...manifest.keys()].map((relativePath) => [relativePath, resolveTarget(relativePath)]);
  const patches = [
    ['packages/shared-types/src/index.ts', resolveTarget('packages/shared-types/src/index.ts'), patchIndex],
    ['apps/api/src/app.ts', resolveTarget('apps/api/src/app.ts'), patchApp],
    ['apps/api/package.json', resolveTarget('apps/api/package.json'), patchPackage]
  ];

  console.log('EventHall Batch 7 targets from ' + root + ':');
  for (const [relativePath, target] of created) {
    console.log('  ' + relativePath + ' — ' + (fs.existsSync(target) ? 'exists' : 'new'));
  }
  for (const [relativePath, target] of patches) {
    console.log('  ' + relativePath + ' — patch ' + (fs.existsSync(target) ? 'existing' : 'MISSING'));
  }

  const missing = patches.filter(([, target]) => !fs.existsSync(target));
  if (missing.length > 0) {
    console.error('Required files are missing. No files were written.');
    for (const [relativePath] of missing) console.error('  ' + relativePath);
    process.exitCode = 1;
    return;
  }

  const existingCreated = created.filter(([, target]) => fs.existsSync(target));
  if ((existingCreated.length > 0 || patches.length > 0) && !force) {
    console.error('This batch patches existing files. Re-run with --force. No files were written.');
    process.exitCode = 1;
    return;
  }

  const patched = patches.map(([relativePath, target, patch]) => [relativePath, target, patch(fs.readFileSync(target, 'utf8'))]);
  const backups = [
    ...existingCreated.map(([relativePath, target]) => [relativePath, target, backupName(target)]),
    ...patches.map(([relativePath, target]) => [relativePath, target, backupName(target)])
  ];

  if (dryRun) {
    console.log('Backups that --force would create:');
    for (const [relativePath, , backup] of backups) {
      console.log('  ' + relativePath + ' -> ' + path.relative(root, backup));
    }
    console.log('[DRY RUN] No files written.');
    return;
  }

  try {
    for (const [relativePath, target, backup] of backups) {
      fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
      console.log('Backup: ' + relativePath + ' -> ' + path.relative(root, backup));
    }
    for (const [relativePath, target] of created) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const content = manifest.get(relativePath);
      if (typeof content !== 'string') throw new Error('Missing content for ' + relativePath);
      fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'w' });
      console.log('Wrote: ' + relativePath);
    }
    for (const [relativePath, target, content] of patched) {
      fs.writeFileSync(target, content, { encoding: 'utf8' });
      console.log('Patched: ' + relativePath);
    }

    const indexText = fs.readFileSync(resolveTarget('packages/shared-types/src/index.ts'), 'utf8');
    const appText = fs.readFileSync(resolveTarget('apps/api/src/app.ts'), 'utf8');
    const packageText = fs.readFileSync(resolveTarget('apps/api/package.json'), 'utf8');
    if (indexText.indexOf("export * from './operations-inquiries';") < 0) {
      throw new Error('index.ts patch did not land.');
    }
    if (appText.indexOf("app.use('/api/v1/operations/inquiries', operationsInquiriesRouter);") < 0) {
      throw new Error('app.ts patch did not land.');
    }
    if (packageText.indexOf('test/operations-inquiries.test.ts') < 0) {
      throw new Error('package.json patch did not land.');
    }
    console.log('Batch 7 files written.');
  } catch (error) {
    console.error('Write failed. Existing files were not deleted; backups are retained where created.');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}