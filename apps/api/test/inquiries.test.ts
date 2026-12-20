import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createInquiriesRouter } from '../src/modules/inquiries/inquiries.routes';
import type { InquiryRepository, InquiryRecord, InquiryWrite } from '../src/modules/inquiries/inquiries.service';
import type { SpacesRepository } from '../src/modules/spaces/spaces.service';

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
  delete (payload as Record<string, unknown>).spaceSlug;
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
