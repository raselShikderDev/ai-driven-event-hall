#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const root = fs.realpathSync(process.cwd());
const target = path.join(root, 'apps/api/test/portal-quotes.test.ts');

const content = `import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createPortalQuotesRouter } from '../src/modules/quotes/portal-quotes.routes';
import { signToken } from '../src/modules/auth/auth.service';
import type { ExtendedQuotesRepository } from '../src/modules/quotes/quotes.service';
import type { QuoteRecord } from '../src/modules/quotes/quotes.service';

const customerAId = '11111111-1111-4111-8111-111111111111';
const customerBId = '22222222-2222-4222-8222-222222222222';

const validQuoteId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const expiredQuoteId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const reservationId1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const reservationId2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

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
  quotes.set(validQuoteId, {
    quote: {
      id: validQuoteId,
      reservationId: reservationId1,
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
  quotes.set(expiredQuoteId, {
    quote: {
      id: expiredQuoteId,
      reservationId: reservationId2,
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
      const id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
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
  const res = await request(app).get('/api/v1/portal/me/quotes/' + validQuoteId);
  assert.equal(res.status, 401);
});

test('Customer Alice can view her own quote', async () => {
  const app = appWithRepo(createMemoryPortalRepository());
  const res = await request(app)
    .get('/api/v1/portal/me/quotes/' + validQuoteId)
    .set('Authorization', 'Bearer ' + customerAToken);

  assert.equal(res.status, 200);
  assert.equal(res.body.quote.id, validQuoteId);
  assert.equal(res.body.quote.subtotalMinor, 100000);
});

test('Customer Bob is forbidden (403) from inspecting Alice quote', async () => {
  const app = appWithRepo(createMemoryPortalRepository());
  const res = await request(app)
    .get('/api/v1/portal/me/quotes/' + validQuoteId)
    .set('Authorization', 'Bearer ' + customerBToken);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('Accepting quote with wrong version fails with 409 VERSION_MISMATCH', async () => {
  const app = appWithRepo(createMemoryPortalRepository());
  const res = await request(app)
    .post('/api/v1/portal/me/quotes/' + validQuoteId + '/accept')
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
    .post('/api/v1/portal/me/quotes/' + expiredQuoteId + '/accept')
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
    .post('/api/v1/portal/me/quotes/' + validQuoteId + '/accept')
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
    .post('/api/v1/portal/me/quotes/' + validQuoteId + '/accept')
    .set('Authorization', 'Bearer ' + customerAToken)
    .send({ expectedVersion: 1, acceptTerms: true });

  // Second attempt
  const res = await request(app)
    .post('/api/v1/portal/me/quotes/' + validQuoteId + '/accept')
    .set('Authorization', 'Bearer ' + customerAToken)
    .send({ expectedVersion: 1, acceptTerms: true });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'INVALID_STATE_TRANSITION');
});
`;

fs.writeFileSync(target, content, 'utf8');
console.log('✅ Corrected apps/api/test/portal-quotes.test.ts with valid UUID IDs.');