import assert from 'node:assert/strict';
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
