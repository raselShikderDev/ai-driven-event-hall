import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { signToken } from '../src/modules/auth/auth.service';
import { createQuotesRouter } from '../src/modules/quotes/quotes.routes';
import type { QuotesRepository, QuoteRecord } from '../src/modules/quotes/quotes.service';

function createMemoryRepository(): QuotesRepository {
  const store = new Map<string, QuoteRecord>();
  return {
    async findLatestByReservation(resId: string) {
      const list = [...store.values()].filter((q) => q.reservationId === resId);
      list.sort((a, b) => b.version - a.version);
      return list[0] || null;
    },
    async findById(id: string) {
      return store.get(id) || null;
    },
    async createDraft(rec) {
      const id = '00000000-0000-4000-8000-' + String(store.size + 1).padStart(12, '0');
      const full: QuoteRecord = { ...rec, id, createdAt: new Date() };
      store.set(id, full);
      return full;
    },
    async supersedeOlderDrafts(resId: string, currentId: string) {
      for (const [id, q] of store.entries()) {
        if (q.reservationId === resId && id !== currentId && q.status === 'DRAFT') {
          q.status = 'SUPERSEDED';
        }
      }
    },
    async updateStatus(id: string, status: any, expiresAt?: Date) {
      const q = store.get(id);
      if (!q) throw new Error('Not found');
      q.status = status;
      if (expiresAt) q.expiresAt = expiresAt;
      return q;
    }
  };
}

function appWithRepo(repo: QuotesRepository) {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/v1/operations/quotes', createQuotesRouter(repo));
  return app;
}

// Valid UUIDs required by AuthTokenPayloadSchema
const coordinatorToken = signToken({
  sub: 'c0000000-0000-4000-8000-000000000001',
  email: 'c@eventhall.local',
  role: 'COORDINATOR',
  fullName: 'Coordinator One'
});

const customerToken = signToken({
  sub: 'd0000000-0000-4000-8000-000000000002',
  email: 'cust@example.com',
  role: 'CUSTOMER',
  fullName: 'Alice Cust'
});

test('POST /api/v1/operations/quotes requires authentication', async () => {
  const app = appWithRepo(createMemoryRepository());
  const res = await request(app).post('/api/v1/operations/quotes').send({});
  assert.equal(res.status, 401);
});

test('POST /api/v1/operations/quotes forbids CUSTOMER role', async () => {
  const app = appWithRepo(createMemoryRepository());
  const res = await request(app)
    .post('/api/v1/operations/quotes')
    .set('Authorization', 'Bearer ' + customerToken)
    .send({});
  assert.equal(res.status, 403);
});

test('drafting a quote computes server-authoritative line subtotals and deposit', async () => {
  const repo = createMemoryRepository();
  const app = appWithRepo(repo);
  const res = await request(app)
    .post('/api/v1/operations/quotes')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send({
      reservationId: '11111111-1111-4111-8111-111111111111',
      currency: 'USD',
      lines: [
        { code: 'HALL', description: 'Main Hall', quantity: 2, unitPriceMinor: 10000 },
        { code: 'AV', description: 'Projector', quantity: 1, unitPriceMinor: 5000 }
      ],
      termsContent: 'Standard event rental terms and conditions apply.',
      depositRatio: 0.25
    });

  assert.equal(res.status, 201);
  assert.equal(res.body.quote.version, 1);
  assert.equal(res.body.quote.status, 'DRAFT');
  assert.equal(res.body.quote.subtotalMinor, 25000);
  assert.equal(res.body.quote.depositRequiredMinor, 6250);
});

test('drafting subsequent quote increments version and supersedes previous draft', async () => {
  const repo = createMemoryRepository();
  const app = appWithRepo(repo);
  const reservationId = '22222222-2222-4222-8222-222222222222';
  const payload = {
    reservationId,
    currency: 'USD',
    lines: [{ code: 'HALL', description: 'Hall', quantity: 1, unitPriceMinor: 10000 }],
    termsContent: 'Standard terms.'
  };

  const first = await request(app)
    .post('/api/v1/operations/quotes')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send(payload);
  assert.equal(first.status, 201);
  assert.equal(first.body.quote.version, 1);

  const second = await request(app)
    .post('/api/v1/operations/quotes')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send(payload);
  assert.equal(second.status, 201);
  assert.equal(second.body.quote.version, 2);

  const oldRecord = await repo.findById(first.body.quote.id);
  assert.equal(oldRecord?.status, 'SUPERSEDED');
});

test('sending a draft transitions status to SENT and sets expiresAt', async () => {
  const repo = createMemoryRepository();
  const app = appWithRepo(repo);
  const draft = await request(app)
    .post('/api/v1/operations/quotes')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send({
      reservationId: '33333333-3333-4333-8333-333333333333',
      currency: 'USD',
      lines: [{ code: 'ROOM', description: 'Room A', quantity: 1, unitPriceMinor: 20000 }],
      termsContent: 'Terms content.'
    });
  assert.equal(draft.status, 201);

  const sent = await request(app)
    .post('/api/v1/operations/quotes/' + draft.body.quote.id + '/send')
    .set('Authorization', 'Bearer ' + coordinatorToken)
    .send({ expiryHours: 48 });

  assert.equal(sent.status, 200);
  assert.equal(sent.body.quote.status, 'SENT');
  assert.ok(sent.body.quote.expiresAt);
});

test('cannot re-send a quote that is not DRAFT', async () => {
  const app = appWithRepo(createMemoryRepository());
  const authorization = 'Bearer ' + coordinatorToken;

  const draft = await request(app)
    .post('/api/v1/operations/quotes')
    .set('Authorization', authorization)
    .send({
      reservationId: '33333333-3333-4333-8333-333333333333',
      currency: 'USD',
      lines: [{ code: 'ROOM', description: 'Room A', quantity: 1, unitPriceMinor: 20000 }],
      termsContent: 'Terms content.'
    });

  assert.equal(draft.status, 201, JSON.stringify(draft.body));

  const sendPath = '/api/v1/operations/quotes/' + draft.body.quote.id + '/send';

  const first = await request(app)
    .post(sendPath)
    .set('Authorization', authorization)
    .send({ expiryHours: 48 });

  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.quote.status, 'SENT');

  const second = await request(app)
    .post(sendPath)
    .set('Authorization', authorization)
    .send({ expiryHours: 48 });

  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.equal(second.body.error.code, 'INVALID_STATE_TRANSITION');
});

test('GET /api/v1/operations/quotes/:id returns 404 for non-existent quote', async () => {
  const app = appWithRepo(createMemoryRepository());
  const res = await request(app)
    .get('/api/v1/operations/quotes/00000000-0000-0000-0000-000000000000')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(res.status, 404);
});
