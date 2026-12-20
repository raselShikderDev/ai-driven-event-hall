import assert from 'node:assert/strict';
import test from 'node:test';
import type { QuoteResponse } from '@eventhall/shared-types';
import { loadPortalQuote, portalQuoteReducer, initialPortalQuoteState } from '../src/modules/portal-quotes/portal-quotes.slice';
import { describeQuoteState, formatMinorAmount } from '../src/modules/portal-quotes/quote-view';
import { quoteRequestError } from '../src/modules/portal-quotes/portal-quotes.api';

const id = '11111111-1111-4111-8111-111111111111';
const quote: QuoteResponse = {
  id, reservationId: '22222222-2222-4222-8222-222222222222', version: 2,
  status: 'SENT', currency: 'USD', lines: [{ code: 'HALL', description: 'Hall', quantity: 1, unitPriceMinor: 20000, amountMinor: 20000 }],
  subtotalMinor: 20000, depositRequiredMinor: 5000, termsContent: 'Example terms for tests only.',
  expiresAt: '2030-06-01T12:00:00.000Z', acceptedAt: null, createdAt: '2030-05-01T12:00:00.000Z'
};

test('quote status never claims acceptance or payment confirms booking', () => {
  assert.match(describeQuoteState(quote, Date.parse('2030-05-02T00:00:00Z')), /not a confirmed reservation|does not reserve/i);
  assert.match(describeQuoteState({ ...quote, status: 'ACCEPTED' }), /not confirmed/i);
  assert.match(describeQuoteState(quote, Date.parse('2030-06-02T00:00:00Z')), /expired/i);
  assert.match(describeQuoteState({ ...quote, status: 'SUPERSEDED' }), /newer version/i);
});

test('money formatting respects minor-unit conventions', () => {
  assert.match(formatMinorAmount(1234, 'USD'), /12.34/);
  assert.match(formatMinorAmount(1234, 'JPY'), /1,234/);
});

test('loading a different quote clears private prior quote data and ignores stale replies', () => {
  const otherId = '33333333-3333-4333-8333-333333333333';
  const pendingA = portalQuoteReducer(initialPortalQuoteState, loadPortalQuote.pending('request-a', id));
  const loadedA = portalQuoteReducer(pendingA, loadPortalQuote.fulfilled(quote, 'request-a', id));
  assert.equal(loadedA.quote?.id, id);
  const pendingB = portalQuoteReducer(loadedA, loadPortalQuote.pending('request-b', otherId));
  assert.equal(pendingB.quote, null);
  assert.equal(pendingB.loading, true);
  const staleA = portalQuoteReducer(pendingB, loadPortalQuote.fulfilled(quote, 'request-a', id));
  assert.equal(staleA.quote, null);
  assert.equal(staleA.requestedId, otherId);
});

test('API failures expose no private response body and allow retry', () => {
  assert.equal(quoteRequestError(new Error('secret from network')), 'Quote could not be loaded. Try again.');
  const pending = portalQuoteReducer(initialPortalQuoteState, loadPortalQuote.pending('request-c', id));
  const rejected = portalQuoteReducer(pending, loadPortalQuote.rejected(null, 'request-c', id, 'Cannot reach the API.'));
  assert.equal(rejected.loading, false);
  assert.equal(rejected.quote, null);
  assert.equal(rejected.error, 'Cannot reach the API.');
});
