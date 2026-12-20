import assert from 'node:assert/strict';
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
