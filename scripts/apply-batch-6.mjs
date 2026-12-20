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
  console.error('Run this from the EventHall project root. apps/api/src/app.ts was not found.');
  process.exit(1);
}

const manifest = new Map([
  [
    'packages/shared-types/src/inquiries.ts',
    `import { z } from 'zod';

export const InquiryStatusSchema = z.enum(['new', 'reviewing', 'quoted', 'converted', 'closed']);

export const CreateInquiryRequestSchema = z.object({
  eventType: z.string().trim().min(1).max(80),
  preferredStart: z.string().datetime({ offset: true }),
  preferredEnd: z.string().datetime({ offset: true }),
  guestCount: z.number().int().positive().max(100000),
  spaceSlug: z.string().trim().min(1).max(120).optional(),
  contactName: z.string().trim().min(1).max(120),
  contactEmail: z.string().trim().email().max(254),
  contactPhone: z.string().trim().min(7).max(30).optional(),
  eventDescription: z.string().trim().min(1).max(2000),
  termsAccepted: z.literal(true),
  marketingConsent: z.boolean().optional(),
  companyWebsite: z.string().trim().max(200).optional()
}).strict();

export const InquiryAcknowledgementSchema = z.object({
  reference: z.string().min(1),
  status: InquiryStatusSchema,
  dateReserved: z.literal(false),
  availability: z.enum(['unchecked', 'open', 'overlap']),
  replayed: z.boolean(),
  message: z.string().min(1)
}).strict();

export type CreateInquiryRequest = z.infer<typeof CreateInquiryRequestSchema>;
export type InquiryAcknowledgement = z.infer<typeof InquiryAcknowledgementSchema>;
`
  ],
  [
    'apps/api/src/services/inquiries.service.ts',
    `import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '@eventhall/database';
import { checkAvailability, type SpacesRepository } from './spaces.service';

export const INQUIRY_IDEMPOTENCY_SCOPE = 'inquiry.create';
export type InquiryAvailability = 'unchecked' | 'open' | 'overlap';
export type InquiryStatus = 'new' | 'reviewing' | 'quoted' | 'converted' | 'closed';

export interface InquiryRecord {
  id: string;
  reference: string;
  status: InquiryStatus;
  availability: InquiryAvailability;
  requestFingerprint: string;
  idempotencyKey: string | null;
}

export interface CreateInquiryInput {
  eventType: string;
  preferredStart: string;
  preferredEnd: string;
  guestCount: number;
  spaceSlug?: string;
  contactName: string;
  contactEmail: string;
  contactPhone?: string;
  eventDescription: string;
  termsAccepted: true;
  marketingConsent?: boolean;
}

export interface InquiryWrite {
  reference: string;
  idempotencyKey: string | null;
  requestFingerprint: string;
  eventType: string;
  preferredStart: Date;
  preferredEnd: Date;
  guestCount: number;
  spaceSlug: string | null;
  contactName: string;
  contactEmail: string;
  contactPhone: string | null;
  eventDescription: string;
  termsAccepted: true;
  marketingConsent: boolean;
  availability: InquiryAvailability;
  outboxType: 'inquiry.received';
  outboxPayload: Record<string, unknown>;
}

export interface InquiryRepository {
  findByIdempotencyKey(key: string): Promise<InquiryRecord | null>;
  createInquiry(input: InquiryWrite): Promise<InquiryRecord>;
}

function isWholeNumber(value: string): boolean {
  if (value.length === 0) return false;
  for (const char of value) {
    if (char < '0' || char > '9') return false;
  }
  return true;
}

function isIdempotencyKey(value: string): boolean {
  if (value.length < 8 || value.length > 80) return false;
  for (const char of value) {
    const ok = (char >= 'a' && char <= 'z')
      || (char >= 'A' && char <= 'Z')
      || (char >= '0' && char <= '9')
      || char === '.'
      || char === '_'
      || char === ':'
      || char === '-';
    if (!ok) return false;
  }
  return true;
}

export function readIdempotencyKey(raw: string | undefined): { ok: true; key: string | null } | { ok: false } {
  if (raw === undefined || raw.trim() === '') return { ok: true, key: null };
  const key = raw.trim();
  if (!isIdempotencyKey(key)) return { ok: false };
  return { ok: true, key };
}

export function fingerprintInquiry(input: CreateInquiryInput): string {
  return createHash('sha256').update(JSON.stringify({
    contactEmail: input.contactEmail,
    contactName: input.contactName,
    contactPhone: input.contactPhone ?? null,
    eventDescription: input.eventDescription,
    eventType: input.eventType,
    guestCount: input.guestCount,
    marketingConsent: input.marketingConsent ?? false,
    preferredEnd: input.preferredEnd,
    preferredStart: input.preferredStart,
    spaceSlug: input.spaceSlug ?? null,
    termsAccepted: true
  })).digest('hex');
}

export function createInquiryReference(bytes: () => Buffer = () => randomBytes(4)): string {
  return 'INQ-' + bytes().toString('hex').toUpperCase();
}

export function readInquiryResponseTargetHours(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.VENUE_INQUIRY_RESPONSE_TARGET_HOURS;
  if (raw === undefined || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  if (!isWholeNumber(trimmed)) {
    throw new Error('VENUE_INQUIRY_RESPONSE_TARGET_HOURS must be a whole number of hours when set.');
  }
  const hours = Number(trimmed);
  if (hours < 1 || hours > 720) {
    throw new Error('VENUE_INQUIRY_RESPONSE_TARGET_HOURS must be from 1 to 720 when set.');
  }
  return hours;
}

export function acknowledgementMessage(availability: InquiryAvailability, targetHours: number | undefined): string {
  const base = 'Your request was received. This inquiry does not reserve the date.';
  const fit = availability === 'open'
    ? ' The requested time is currently open, but it is not held.'
    : availability === 'overlap'
      ? ' The requested time is not currently open. Staff can suggest another time or space.'
      : ' No space was selected, so availability was not checked.';
  const target = targetHours === undefined ? '' : ' Configured review target: ' + String(targetHours) + ' hours.';
  return base + fit + target;
}

export async function submitInquiry(
  inquiries: InquiryRepository,
  spaces: SpacesRepository,
  input: CreateInquiryInput,
  idempotencyHeader: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): Promise<
  | { status: 'invalid_idempotency_key' }
  | { status: 'invalid_range' }
  | { status: 'not_found' }
  | { status: 'capacity' }
  | { status: 'idempotency_conflict' }
  | { status: 'ok'; replayed: boolean; inquiry: InquiryRecord; message: string }
> {
  const keyResult = readIdempotencyKey(idempotencyHeader);
  if (!keyResult.ok) return { status: 'invalid_idempotency_key' };

  const fingerprint = fingerprintInquiry(input);
  if (keyResult.key) {
    const existing = await inquiries.findByIdempotencyKey(keyResult.key);
    if (existing) {
      if (existing.requestFingerprint !== fingerprint) return { status: 'idempotency_conflict' };
      return {
        status: 'ok',
        replayed: true,
        inquiry: existing,
        message: acknowledgementMessage(existing.availability, readInquiryResponseTargetHours(env))
      };
    }
  }

  const start = new Date(input.preferredStart);
  const end = new Date(input.preferredEnd);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    return { status: 'invalid_range' };
  }

  let availability: InquiryAvailability = 'unchecked';
  if (input.spaceSlug) {
    const space = await spaces.findActiveSpaceBySlug(input.spaceSlug);
    if (!space) return { status: 'not_found' };
    if (input.guestCount > Math.max(space.capacitySeated, space.capacityStanding)) return { status: 'capacity' };
    const fit = await checkAvailability(spaces, input.spaceSlug, start, end, env);
    if (fit.status === 'not_found') return { status: 'not_found' };
    if (fit.status === 'invalid_range') return { status: 'invalid_range' };
    availability = fit.available ? 'open' : 'overlap';
  }

  const reference = createInquiryReference();
  const created = await inquiries.createInquiry({
    reference,
    idempotencyKey: keyResult.key,
    requestFingerprint: fingerprint,
    eventType: input.eventType,
    preferredStart: start,
    preferredEnd: end,
    guestCount: input.guestCount,
    spaceSlug: input.spaceSlug ?? null,
    contactName: input.contactName,
    contactEmail: input.contactEmail,
    contactPhone: input.contactPhone ?? null,
    eventDescription: input.eventDescription,
    termsAccepted: true,
    marketingConsent: input.marketingConsent ?? false,
    availability,
    outboxType: 'inquiry.received',
    outboxPayload: {
      reference,
      type: 'inquiry.received',
      dateReserved: false,
      availability
    }
  });

  return {
    status: 'ok',
    replayed: false,
    inquiry: created,
    message: acknowledgementMessage(availability, readInquiryResponseTargetHours(env))
  };
}

type CreatedRow = {
  id: string;
  reference: string;
  status: InquiryStatus;
  availability: string;
  requestFingerprint: string;
  idempotencyKey: string | null;
};

type InquiryDelegate = {
  findUnique(args: unknown): Promise<CreatedRow | null>;
  create(args: unknown): Promise<CreatedRow>;
};

type DatabaseClient = {
  inquiry: InquiryDelegate;
  $transaction<T>(fn: (tx: { inquiry: InquiryDelegate; inquiryOutbox: { create(args: unknown): Promise<unknown> } }) => Promise<T>): Promise<T>;
};

const db = prisma as unknown as DatabaseClient;

function asAvailability(value: string): InquiryAvailability {
  if (value === 'unchecked' || value === 'open' || value === 'overlap') return value;
  throw new Error('Stored inquiry availability is invalid.');
}

function toRecord(row: CreatedRow): InquiryRecord {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    availability: asAvailability(row.availability),
    requestFingerprint: row.requestFingerprint,
    idempotencyKey: row.idempotencyKey
  };
}

function idempotencyWhere(key: string) {
  return {
    idempotencyScope_idempotencyKey: {
      idempotencyScope: INQUIRY_IDEMPOTENCY_SCOPE,
      idempotencyKey: key
    }
  };
}

export const prismaInquiryRepository: InquiryRepository = {
  async findByIdempotencyKey(key) {
    const row = await db.inquiry.findUnique({ where: idempotencyWhere(key) });
    return row ? toRecord(row) : null;
  },
  async createInquiry(input) {
    try {
      const row = await db.$transaction(async (tx) => {
        const created = await tx.inquiry.create({
          data: {
            reference: input.reference,
            idempotencyScope: input.idempotencyKey ? INQUIRY_IDEMPOTENCY_SCOPE : null,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint: input.requestFingerprint,
            status: 'new',
            eventType: input.eventType,
            preferredStart: input.preferredStart,
            preferredEnd: input.preferredEnd,
            guestCount: input.guestCount,
            spaceSlug: input.spaceSlug,
            contactName: input.contactName,
            contactEmail: input.contactEmail,
            contactPhone: input.contactPhone,
            eventDescription: input.eventDescription,
            termsAccepted: true,
            marketingConsent: input.marketingConsent,
            availability: input.availability
          }
        });
        await tx.inquiryOutbox.create({
          data: {
            inquiryId: created.id,
            type: input.outboxType,
            payload: input.outboxPayload
          }
        });
        return created;
      });
      return toRecord(row);
    } catch (error) {
      const code = typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined;
      if (code === 'P2002' && input.idempotencyKey) {
        const existing = await db.inquiry.findUnique({ where: idempotencyWhere(input.idempotencyKey) });
        if (existing && existing.requestFingerprint === input.requestFingerprint) return toRecord(existing);
      }
      throw error;
    }
  }
};
`
  ],
  [
    'apps/api/src/routes/inquiries.ts',
    `import { Router } from 'express';
import { CreateInquiryRequestSchema, InquiryAcknowledgementSchema } from '@eventhall/shared-types';
import { prismaInquiryRepository, submitInquiry, type InquiryRepository } from '../services/inquiries.service';
import { prismaSpacesRepository, type SpacesRepository } from '../services/spaces.service';

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

export function createInquiriesRouter(
  inquiries: InquiryRepository = prismaInquiryRepository,
  spaces: SpacesRepository = prismaSpacesRepository
): Router {
  const router = Router();

  router.post('/', async (request, response, next) => {
    try {
      const parsed = CreateInquiryRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(422).json(errorBody(
          'VALIDATION_ERROR',
          'The inquiry request is invalid. Required terms must be accepted, and the contact, time, and guest fields must be valid.'
        ));
        return;
      }

      const { companyWebsite, ...inquiry } = parsed.data;
      if (companyWebsite) {
        response.status(422).json(errorBody('VALIDATION_ERROR', 'The inquiry request could not be accepted.'));
        return;
      }

      const result = await submitInquiry(
        inquiries,
        spaces,
        inquiry,
        request.header('Idempotency-Key') ?? undefined
      );

      if (result.status === 'invalid_idempotency_key' || result.status === 'invalid_range') {
        response.status(422).json(errorBody(
          'VALIDATION_ERROR',
          result.status === 'invalid_range'
            ? 'preferredEnd must be after preferredStart.'
            : 'Idempotency-Key must be 8 to 80 characters and use only letters, numbers, dots, underscores, colons, or hyphens.'
        ));
        return;
      }
      if (result.status === 'not_found') {
        response.status(404).json(errorBody('NOT_FOUND', 'That space was not found.'));
        return;
      }
      if (result.status === 'capacity') {
        response.status(422).json(errorBody(
          'CAPACITY_EXCEEDED',
          'The guest count does not fit the selected space. Change the guest count or choose another space. No date was reserved.'
        ));
        return;
      }
      if (result.status === 'idempotency_conflict') {
        response.status(409).json(errorBody(
          'IDEMPOTENCY_CONFLICT',
          'This Idempotency-Key was already used for a different inquiry request.'
        ));
        return;
      }

      response.status(result.replayed ? 200 : 201).json(InquiryAcknowledgementSchema.parse({
        reference: result.inquiry.reference,
        status: result.inquiry.status,
        dateReserved: false,
        availability: result.inquiry.availability,
        replayed: result.replayed,
        message: result.message
      }));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export const inquiriesRouter = createInquiriesRouter();
`
  ],
  [
    'apps/api/test/inquiries.test.ts',
    `import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createInquiriesRouter } from '../src/routes/inquiries';
import type { InquiryRepository, InquiryRecord, InquiryWrite } from '../src/services/inquiries.service';
import type { SpacesRepository } from '../src/services/spaces.service';

const space = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Grand Hall',
  slug: 'grand-hall',
  capacitySeated: 100,
  capacityStanding: 150,
  basePriceCents: 250000,
  isActive: true
};

function requestBody(overrides: Record<string, unknown> = {}) {
  return {
    eventType: 'Wedding',
    preferredStart: '2026-06-01T10:00:00.000Z',
    preferredEnd: '2026-06-01T14:00:00.000Z',
    guestCount: 80,
    spaceSlug: 'grand-hall',
    contactName: 'Amina Khan',
    contactEmail: 'amina@example.com',
    eventDescription: 'Evening reception with dinner.',
    termsAccepted: true,
    ...overrides
  };
}

function memory(allocations: Array<{ startTime: Date; endTime: Date }> = []) {
  const rows: InquiryRecord[] = [];
  const writes: InquiryWrite[] = [];
  const inquiries: InquiryRepository = {
    async findByIdempotencyKey(key) {
      return rows.find((row) => row.idempotencyKey === key) ?? null;
    },
    async createInquiry(input) {
      const row: InquiryRecord = {
        id: '22222222-2222-4222-8222-' + String(rows.length + 1).padStart(12, '0'),
        reference: input.reference,
        status: 'new',
        availability: input.availability,
        requestFingerprint: input.requestFingerprint,
        idempotencyKey: input.idempotencyKey
      };
      rows.push(row);
      writes.push(input);
      return row;
    }
  };
  const spaces: SpacesRepository = {
    async listActiveSpaces() {
      return [space];
    },
    async findActiveSpaceBySlug(slug) {
      return slug === space.slug ? space : null;
    },
    async listActiveAllocations() {
      return allocations;
    }
  };
  const app = express();
  app.use(express.json());
  app.use('/api/v1/inquiries', createInquiriesRouter(inquiries, spaces));
  return { app, rows, writes };
}

test('POST /api/v1/inquiries accepts a request and does not reserve the date', async () => {
  const state = memory();
  const response = await request(state.app).post('/api/v1/inquiries').send(requestBody());
  const saved = state.writes[0];

  assert.equal(response.status, 201);
  assert.equal(response.body.dateReserved, false);
  assert.equal(response.body.status, 'new');
  assert.equal(response.body.availability, 'open');
  assert.equal(response.body.replayed, false);
  assert.equal(response.body.reference.startsWith('INQ-'), true);
  assert.equal(response.body.reference.length, 12);
  assert.equal(response.body.message.includes('does not reserve'), true);
  assert.equal(JSON.stringify(response.body).includes('amina@example.com'), false);
  assert.equal(state.rows.length, 1);
  assert.ok(saved);
  assert.equal(saved.outboxType, 'inquiry.received');
  assert.equal(saved.outboxPayload.dateReserved, false);
});

test('POST /api/v1/inquiries rejects missing terms and unknown fields', async () => {
  const state = memory();
  const missingTerms = await request(state.app).post('/api/v1/inquiries').send(requestBody({ termsAccepted: false }));
  const extraField = await request(state.app).post('/api/v1/inquiries').send(requestBody({ dateReserved: true }));

  assert.equal(missingTerms.status, 422);
  assert.equal(missingTerms.body.error.code, 'VALIDATION_ERROR');
  assert.equal(extraField.status, 422);
  assert.equal(state.rows.length, 0);
});

test('POST /api/v1/inquiries keeps marketing consent optional and separate', async () => {
  const state = memory();
  const payload = requestBody();
  delete payload.spaceSlug;
  const response = await request(state.app).post('/api/v1/inquiries').send(payload);
  const saved = state.writes[0];

  assert.equal(response.status, 201);
  assert.equal(response.body.availability, 'unchecked');
  assert.equal(response.body.dateReserved, false);
  assert.ok(saved);
  assert.equal(saved.marketingConsent, false);
  assert.equal(saved.spaceSlug, null);
});

test('POST /api/v1/inquiries can record an overlap without exposing another booking', async () => {
  const state = memory([{
    startTime: new Date('2026-06-01T12:00:00.000Z'),
    endTime: new Date('2026-06-01T16:00:00.000Z')
  }]);
  const response = await request(state.app).post('/api/v1/inquiries').send(requestBody({
    preferredStart: '2026-06-01T15:00:00.000Z',
    preferredEnd: '2026-06-01T18:00:00.000Z'
  }));
  const serialized = JSON.stringify(response.body);

  assert.equal(response.status, 201);
  assert.equal(response.body.dateReserved, false);
  assert.equal(response.body.availability, 'overlap');
  assert.equal(response.body.message.includes('does not reserve'), true);
  assert.equal(serialized.includes('customer'), false);
  assert.equal(serialized.includes('reservation'), false);
  assert.equal(serialized.includes('example.com'), false);
  assert.equal(state.rows.length, 1);
});

test('POST /api/v1/inquiries does not save a guest count the space cannot fit', async () => {
  const state = memory();
  const response = await request(state.app).post('/api/v1/inquiries').send(requestBody({ guestCount: 200 }));

  assert.equal(response.status, 422);
  assert.equal(response.body.error.code, 'CAPACITY_EXCEEDED');
  assert.equal(response.body.error.message.includes('No date was reserved'), true);
  assert.equal(state.rows.length, 0);
});

test('POST /api/v1/inquiries does not save an unknown space', async () => {
  const state = memory();
  const response = await request(state.app).post('/api/v1/inquiries').send(requestBody({ spaceSlug: 'missing-hall' }));

  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, 'NOT_FOUND');
  assert.equal(state.rows.length, 0);
});

test('the same Idempotency-Key returns one inquiry and does not reserve a date', async () => {
  const state = memory();
  const first = await request(state.app).post('/api/v1/inquiries').set('Idempotency-Key', 'inquiry-key-001').send(requestBody());
  const second = await request(state.app).post('/api/v1/inquiries').set('Idempotency-Key', 'inquiry-key-001').send(requestBody());

  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(second.body.replayed, true);
  assert.equal(second.body.reference, first.body.reference);
  assert.equal(second.body.dateReserved, false);
  assert.equal(state.rows.length, 1);
  assert.equal(state.writes.length, 1);
});

test('reusing an Idempotency-Key for a different request returns 409', async () => {
  const state = memory();
  const first = await request(state.app).post('/api/v1/inquiries').set('Idempotency-Key', 'inquiry-key-002').send(requestBody());
  const second = await request(state.app).post('/api/v1/inquiries').set('Idempotency-Key', 'inquiry-key-002').send(requestBody({ guestCount: 40 }));

  assert.equal(first.status, 201);
  assert.equal(second.status, 409);
  assert.equal(second.body.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(state.rows.length, 1);
});

test('POST /api/v1/inquiries rejects a bad time range and a bad Idempotency-Key', async () => {
  const state = memory();
  const badRange = await request(state.app).post('/api/v1/inquiries').send(requestBody({
    preferredStart: '2026-06-01T14:00:00.000Z',
    preferredEnd: '2026-06-01T10:00:00.000Z'
  }));
  const badKey = await request(state.app).post('/api/v1/inquiries').set('Idempotency-Key', 'bad key').send(requestBody());

  assert.equal(badRange.status, 422);
  assert.equal(badRange.body.error.code, 'VALIDATION_ERROR');
  assert.equal(badKey.status, 422);
  assert.equal(badKey.body.error.code, 'VALIDATION_ERROR');
  assert.equal(state.rows.length, 0);
});

test('POST /api/v1/inquiries drops a filled companyWebsite field without saving', async () => {
  const state = memory();
  const response = await request(state.app).post('/api/v1/inquiries').send(requestBody({ companyWebsite: 'https://spam.example' }));

  assert.equal(response.status, 422);
  assert.equal(response.body.error.code, 'VALIDATION_ERROR');
  assert.equal(state.rows.length, 0);
});
`
  ],
  [
    'packages/database/prisma/migrations/1_add_inquiries/migration.sql',
    `-- Public inquiry intake only. This does not create a hold, allocation, or reservation.
-- CHECK constraints below are intentional custom SQL. Prisma schema does not represent them.
CREATE TYPE "InquiryStatus" AS ENUM ('new', 'reviewing', 'quoted', 'converted', 'closed');

CREATE TABLE "Inquiry" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reference" TEXT NOT NULL,
    "idempotencyScope" TEXT,
    "idempotencyKey" TEXT,
    "requestFingerprint" TEXT NOT NULL,
    "status" "InquiryStatus" NOT NULL DEFAULT 'new',
    "eventType" TEXT NOT NULL,
    "preferredStart" TIMESTAMPTZ(6) NOT NULL,
    "preferredEnd" TIMESTAMPTZ(6) NOT NULL,
    "guestCount" INTEGER NOT NULL,
    "spaceSlug" TEXT,
    "contactName" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "contactPhone" TEXT,
    "eventDescription" TEXT NOT NULL,
    "termsAccepted" BOOLEAN NOT NULL,
    "marketingConsent" BOOLEAN NOT NULL DEFAULT false,
    "availability" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Inquiry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Inquiry_termsAccepted_check" CHECK ("termsAccepted" = true),
    CONSTRAINT "Inquiry_guestCount_check" CHECK ("guestCount" > 0),
    CONSTRAINT "Inquiry_time_check" CHECK ("preferredEnd" > "preferredStart"),
    CONSTRAINT "Inquiry_availability_check" CHECK ("availability" IN ('unchecked', 'open', 'overlap'))
);

CREATE UNIQUE INDEX "Inquiry_reference_key" ON "Inquiry"("reference");
CREATE UNIQUE INDEX "Inquiry_idempotencyScope_idempotencyKey_key" ON "Inquiry"("idempotencyScope", "idempotencyKey");
CREATE INDEX "Inquiry_status_createdAt_idx" ON "Inquiry"("status", "createdAt");

CREATE TABLE "InquiryOutbox" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "inquiryId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMPTZ(6),
    CONSTRAINT "InquiryOutbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InquiryOutbox_inquiryId_fkey" FOREIGN KEY ("inquiryId") REFERENCES "Inquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "InquiryOutbox_publishedAt_createdAt_idx" ON "InquiryOutbox"("publishedAt", "createdAt");
`
  ]
]);

function insideRoot(target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function resolveTarget(relativePath) {
  if (!relativePath || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw new Error('Invalid or absolute manifest path: ' + relativePath);
  }
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Traversal or ambiguous manifest path: ' + relativePath);
  }
  const target = path.resolve(root, ...parts);
  if (!insideRoot(target)) throw new Error('Target escapes project root: ' + relativePath);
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
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function patchIndex(text) {
  if (text.includes("from './inquiries'") || text.includes('from "./inquiries"')) return text;
  const nl = newline(text);
  return text.replace(/\s*$/, '') + nl + "export * from './inquiries';" + nl;
}

function patchApp(text) {
  if (text.includes('inquiriesRouter')) return text;
  const nl = newline(text);
  const lines = text.split(/\r?\n/);
  let lastImport = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('import ')) lastImport = i;
  }
  if (lastImport < 0) throw new Error('Could not patch apps/api/src/app.ts: no import lines found.');
  lines.splice(lastImport + 1, 0, "import { inquiriesRouter } from './routes/inquiries';");
  const notFoundIndex = lines.findIndex((line) => line.includes('notFoundHandler') && line.includes('app.use'));
  if (notFoundIndex < 0) throw new Error('Could not patch apps/api/src/app.ts: notFoundHandler mount not found.');
  lines.splice(notFoundIndex, 0, "app.use('/api/v1/inquiries', inquiriesRouter);");
  return lines.join(nl);
}

function patchPackage(text) {
  const pkg = JSON.parse(text);
  if (!pkg.scripts || typeof pkg.scripts.test !== 'string') throw new Error('apps/api/package.json has no test script.');
  if (!pkg.scripts.test.includes('test/inquiries.test.ts')) {
    pkg.scripts.test = pkg.scripts.test + ' test/inquiries.test.ts';
  }
  return JSON.stringify(pkg, null, 2) + '\n';
}

function patchSchema(text) {
  if (/\bmodel\s+Inquiry\b/.test(text) || /\bmodel\s+InquiryOutbox\b/.test(text) || /\benum\s+InquiryStatus\b/.test(text)) {
    throw new Error('schema.prisma already defines Inquiry, InquiryOutbox, or InquiryStatus. No files were written.');
  }
  const nl = newline(text);
  const addition = [
    '',
    'enum InquiryStatus {',
    '  new',
    '  reviewing',
    '  quoted',
    '  converted',
    '  closed',
    '}',
    '',
    'model Inquiry {',
    '  id                 String         @id @default(uuid()) @db.Uuid',
    '  reference          String         @unique',
    '  idempotencyScope   String?',
    '  idempotencyKey     String?',
    '  requestFingerprint String',
    '  status             InquiryStatus  @default(new)',
    '  eventType          String',
    '  preferredStart     DateTime       @db.Timestamptz(6)',
    '  preferredEnd       DateTime       @db.Timestamptz(6)',
    '  guestCount         Int',
    '  spaceSlug          String?',
    '  contactName        String',
    '  contactEmail       String',
    '  contactPhone       String?',
    '  eventDescription   String',
    '  termsAccepted      Boolean',
    '  marketingConsent   Boolean        @default(false)',
    '  availability       String',
    '  createdAt          DateTime       @default(now()) @db.Timestamptz(6)',
    '  updatedAt          DateTime       @updatedAt @db.Timestamptz(6)',
    '  outboxEvents       InquiryOutbox[]',
    '',
    '  @@unique([idempotencyScope, idempotencyKey])',
    '  @@index([status, createdAt])',
    '}',
    '',
    'model InquiryOutbox {',
    '  id          String    @id @default(uuid()) @db.Uuid',
    '  inquiryId   String    @db.Uuid',
    '  type        String',
    '  payload     Json',
    '  createdAt   DateTime  @default(now()) @db.Timestamptz(6)',
    '  publishedAt DateTime? @db.Timestamptz(6)',
    '  inquiry     Inquiry   @relation(fields: [inquiryId], references: [id], onDelete: Cascade)',
    '',
    '  @@index([publishedAt, createdAt])',
    '}',
    ''
  ].join(nl);
  return text.replace(/\s*$/, '') + nl + addition;
}

function main() {
  for (const [relativePath, content] of manifest) {
    if (typeof content !== 'string' || content.length === 0) throw new Error('Empty manifest content: ' + relativePath);
    if (content.includes('`')) throw new Error('Unexpected backtick in manifest content: ' + relativePath);
  }

  const created = [...manifest.keys()].map((relativePath) => [relativePath, resolveTarget(relativePath)]);
  const patches = [
    ['packages/shared-types/src/index.ts', resolveTarget('packages/shared-types/src/index.ts'), patchIndex],
    ['apps/api/src/app.ts', resolveTarget('apps/api/src/app.ts'), patchApp],
    ['apps/api/package.json', resolveTarget('apps/api/package.json'), patchPackage],
    ['packages/database/prisma/schema.prisma', resolveTarget('packages/database/prisma/schema.prisma'), patchSchema]
  ];

  console.log('EventHall Batch 6 targets from ' + root + ':');
  for (const [relativePath, target] of created) console.log('  ' + relativePath + ' — ' + (fs.existsSync(target) ? 'exists' : 'new'));
  for (const [relativePath, target] of patches) console.log('  ' + relativePath + ' — patch ' + (fs.existsSync(target) ? 'existing' : 'MISSING'));

  const missingPatches = patches.filter(([, target]) => !fs.existsSync(target));
  if (missingPatches.length > 0) {
    console.error('Required files are missing. No files were written.');
    for (const [relativePath] of missingPatches) console.error('  ' + relativePath);
    process.exitCode = 1;
    return;
  }

  const invalid = [...created, ...patches].filter(([, target]) => fs.existsSync(target) && (!fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink()));
  if (invalid.length > 0) {
    console.error('Refusing to replace a directory or symbolic link.');
    for (const [relativePath] of invalid) console.error('  ' + relativePath);
    process.exitCode = 1;
    return;
  }

  if (!force) {
    console.error('This batch patches existing files. Re-run with --force. No files were written.');
    process.exitCode = 1;
    return;
  }

  const patched = patches.map(([relativePath, target, patch]) => [relativePath, target, patch(fs.readFileSync(target, 'utf8'))]);
  const existingCreated = created.filter(([, target]) => fs.existsSync(target));
  const backups = [
    ...existingCreated.map(([relativePath, target]) => [relativePath, target, backupName(target)]),
    ...patches.map(([relativePath, target]) => [relativePath, target, backupName(target)])
  ];

  if (dryRun) {
    console.log('Backups that --force would create:');
    for (const [relativePath, , backup] of backups) console.log('  ' + relativePath + ' -> ' + path.relative(root, backup));
    console.log('[DRY RUN] No files written.');
    return;
  }

  for (const [relativePath, target, backup] of backups) {
    fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
    console.log('Backup: ' + relativePath + ' -> ' + path.relative(root, backup));
  }
  for (const [relativePath, target] of created) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, manifest.get(relativePath), { encoding: 'utf8', flag: 'w' });
    console.log('Wrote: ' + relativePath);
  }
  for (const [relativePath, target, content] of patched) {
    fs.writeFileSync(target, content, { encoding: 'utf8' });
    console.log('Patched: ' + relativePath);
  }
  console.log('Batch 6 files written.');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}