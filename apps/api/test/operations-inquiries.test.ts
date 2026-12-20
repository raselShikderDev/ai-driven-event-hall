import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createOperationsInquiriesRouter } from '../src/modules/operations-inquiries/operations-inquiries.routes';
import { signToken } from '../src/modules/auth/auth.service';
import type { InquiryRow, OperationsInquiryRepository } from '../src/modules/operations-inquiries/operations-inquiries.service';

const coordinatorToken = signToken({
  sub: 'b0000000-0000-4000-8000-000000000002',
  email: 'coordinator@eventhall.local',
  role: 'COORDINATOR',
  fullName: 'Venue Coordinator'
});

const managerToken = signToken({
  sub: 'c0000000-0000-4000-8000-000000000003',
  email: 'manager@eventhall.local',
  role: 'VENUE_MANAGER',
  fullName: 'Venue Manager'
});

const customerToken = signToken({
  sub: 'd0000000-0000-4000-8000-000000000004',
  email: 'guest@example.com',
  role: 'CUSTOMER',
  fullName: 'Guest Customer'
});

function row(overrides: Partial<InquiryRow> = {}): InquiryRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    reference: 'INQ-1001',
    status: 'new',
    eventType: 'wedding',
    preferredStart: new Date('2026-06-01T10:00:00.000Z'),
    preferredEnd: new Date('2026-06-01T16:00:00.000Z'),
    guestCount: 80,
    spaceSlug: 'grand-hall',
    contactName: 'Amina Khan',
    contactEmail: 'amina@example.com',
    contactPhone: null,
    eventDescription: 'Family dinner and reception',
    termsAccepted: true,
    marketingConsent: false,
    availability: 'overlap',
    createdAt: new Date('2026-05-01T09:00:00.000Z'),
    updatedAt: new Date('2026-05-01T09:00:00.000Z'),
    ...overrides
  };
}

function memoryRepo(seed: InquiryRow[]): OperationsInquiryRepository & { writes: number } {
  const data = seed.map((item) => ({ ...item }));
  const repo = {
    writes: 0,
    async list(filter: { status?: InquiryRow['status']; limit: number }) {
      return data
        .filter((item) => !filter.status || item.status === filter.status)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, filter.limit);
    },
    async findById(id: string) {
      return data.find((item) => item.id === id) ?? null;
    },
    async updateStatus(id: string, status: InquiryRow['status']) {
      const item = data.find((entry) => entry.id === id);
      if (!item) return null;
      repo.writes += 1;
      item.status = status;
      item.updatedAt = new Date('2026-05-02T00:00:00.000Z');
      return item;
    }
  };
  return repo;
}

function appFor(repository: OperationsInquiryRepository) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/operations/inquiries', createOperationsInquiriesRouter(repository));
  return app;
}

test('operations inquiries reject a missing token with 401', async () => {
  const app = appFor(memoryRepo([row()]));
  const list = await request(app).get('/api/v1/operations/inquiries');
  assert.equal(list.status, 401);
  assert.equal(list.body.error.code, 'UNAUTHORIZED');
  const change = await request(app)
    .post('/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status')
    .send({ status: 'reviewing' });
  assert.equal(change.status, 401);
});

test('a customer cannot review inquiries', async () => {
  const app = appFor(memoryRepo([row()]));
  const list = await request(app)
    .get('/api/v1/operations/inquiries')
    .set('Authorization', 'Bearer ' + customerToken);
  assert.equal(list.status, 403);
  assert.equal(list.body.error.code, 'FORBIDDEN');
  const change = await request(app)
    .post('/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status')
    .set('Authorization', 'Bearer ' + customerToken)
    .send({ status: 'reviewing' });
  assert.equal(change.status, 403);
});

test('a coordinator list hides contact email and honors the status filter', async () => {
  const app = appFor(memoryRepo([
    row(),
    row({
      id: '22222222-2222-4222-8222-222222222222',
      reference: 'INQ-1002',
      status: 'reviewing',
      createdAt: new Date('2026-05-03T09:00:00.000Z')
    })
  ]));
  const response = await request(app)
    .get('/api/v1/operations/inquiries?status=new&limit=10')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(response.status, 200);
  assert.equal(response.body.inquiries.length, 1);
  assert.equal(response.body.inquiries[0].reference, 'INQ-1001');
  assert.equal(Object.hasOwn(response.body.inquiries[0], 'contactEmail'), false);
  assert.equal(Object.hasOwn(response.body.inquiries[0], 'eventDescription'), false);
  const badLimit = await request(app)
    .get('/api/v1/operations/inquiries?limit=0')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(badLimit.status, 400);
  assert.equal(badLimit.body.error.code, 'VALIDATION_ERROR');
});

test('inquiry detail is staff-only and a missing id is not a booking', async () => {
  const app = appFor(memoryRepo([row()]));
  const response = await request(app)
    .get('/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(response.status, 200);
  assert.equal(response.body.contactEmail, 'amina@example.com');
  assert.equal(Object.hasOwn(response.body, 'idempotencyKey'), false);
  assert.equal(Object.hasOwn(response.body, 'reservationId'), false);
  const missing = await request(app)
    .get('/api/v1/operations/inquiries/33333333-3333-4333-8333-333333333333')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');
  const badId = await request(app)
    .get('/api/v1/operations/inquiries/not-an-id')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(badId.status, 400);
});

test('allowed review transitions do not reserve a date', async () => {
  const repo = memoryRepo([
    row(),
    row({ id: '22222222-2222-4222-8222-222222222222', reference: 'INQ-1002' })
  ]);
  const app = appFor(repo);
  const reviewing = await request(app)
    .post('/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send({ status: 'reviewing' });
  assert.equal(reviewing.status, 200);
  assert.equal(reviewing.body.status, 'reviewing');
  assert.equal(Object.hasOwn(reviewing.body, 'reservationId'), false);
  assert.equal(Object.hasOwn(reviewing.body, 'holdId'), false);
  assert.equal(Object.hasOwn(reviewing.body, 'paymentId'), false);
  const repeat = await request(app)
    .post('/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send({ status: 'reviewing' });
  assert.equal(repeat.status, 200);
  assert.equal(repo.writes, 1);
  const closed = await request(app)
    .post('/api/v1/operations/inquiries/22222222-2222-4222-8222-222222222222/status')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send({ status: 'closed' });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.status, 'closed');
});

test('a closed inquiry cannot be reopened in this batch', async () => {
  const app = appFor(memoryRepo([row({ status: 'closed' })]));
  const response = await request(app)
    .post('/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send({ status: 'reviewing' });
  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'CONFLICT');
});

test('quoted is not a staff status body in this batch', async () => {
  const app = appFor(memoryRepo([row()]));
  const response = await request(app)
    .post('/api/v1/operations/inquiries/11111111-1111-4111-8111-111111111111/status')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send({ status: 'quoted' });
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, 'VALIDATION_ERROR');
});

test('a venue manager can list the inquiry queue', async () => {
  const app = appFor(memoryRepo([row()]));
  const response = await request(app)
    .get('/api/v1/operations/inquiries')
    .set('Authorization', 'Bearer ' + managerToken);
  assert.equal(response.status, 200);
  assert.equal(response.body.inquiries.length, 1);
});
