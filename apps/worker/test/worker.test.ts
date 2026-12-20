import assert from 'node:assert/strict';
import test from 'node:test';
import { sweepExpiredHolds, type HoldExpiryRepository } from '../src/hold-expiry.service';
import {
  createNotificationDispatcher,
  relayOutboxBatch,
  type InquiryOutboxRecord,
  type OutboxEventRecord,
  type OutboxRepository
} from '../src/outbox-relayer.service';

test('relayOutboxBatch processes OutboxEvent and InquiryOutbox once', async () => {
  const outboxRows: OutboxEventRecord[] = [
    {
      id: 'evt-1',
      aggregateType: 'RESERVATION',
      aggregateId: 'res-1',
      eventType: 'reservation.confirmed',
      payload: { reservationId: 'res-1' },
      retryCount: 0
    }
  ];
  const inquiryRows: InquiryOutboxRecord[] = [
    {
      id: 'inq-evt-1',
      inquiryId: 'inq-1',
      type: 'inquiry.received',
      payload: { reference: 'INQ-001' }
    }
  ];

  const processedIds: string[] = [];
  const publishedInquiryIds: string[] = [];
  const dispatched: string[] = [];

  const repo: OutboxRepository = {
    async fetchPendingOutboxEvents() { return outboxRows; },
    async markOutboxProcessed(id) { processedIds.push(id); },
    async markOutboxFailed() {},
    async fetchPendingInquiryOutbox() { return inquiryRows; },
    async markInquiryOutboxPublished(id) { publishedInquiryIds.push(id); }
  };

  const result = await relayOutboxBatch(
    repo,
    {
      async dispatch(event) {
        dispatched.push(event.id);
      }
    },
    { batchSize: 10, maxRetries: 5 }
  );

  assert.equal(result.outboxProcessed, 1);
  assert.equal(result.outboxFailed, 0);
  assert.equal(result.inquiryOutboxPublished, 1);
  assert.deepEqual(processedIds, ['evt-1']);
  assert.deepEqual(publishedInquiryIds, ['inq-evt-1']);
  assert.deepEqual(dispatched, ['evt-1', 'inq-evt-1']);
});

test('relayOutboxBatch tracks retries and marks FAILED at maxRetries', async () => {
  const failures: Array<{ id: string; retry: number; terminal: boolean; error: string }> = [];
  const repo: OutboxRepository = {
    async fetchPendingOutboxEvents() {
      return [
        {
          id: 'evt-retry',
          aggregateType: 'RESERVATION',
          aggregateId: 'res-2',
          eventType: 'reservation.confirmed',
          payload: {},
          retryCount: 1
        },
        {
          id: 'evt-terminal',
          aggregateType: 'RESERVATION',
          aggregateId: 'res-3',
          eventType: 'reservation.confirmed',
          payload: {},
          retryCount: 4
        }
      ];
    },
    async markOutboxProcessed() {},
    async markOutboxFailed(id, retry, error, terminal) {
      failures.push({ id, retry, terminal, error });
    },
    async fetchPendingInquiryOutbox() { return []; },
    async markInquiryOutboxPublished() {}
  };

  const result = await relayOutboxBatch(
    repo,
    createNotificationDispatcher('unconfigured'),
    { batchSize: 10, maxRetries: 5 }
  );

  assert.equal(result.outboxProcessed, 0);
  assert.equal(result.outboxFailed, 2);
  assert.deepEqual(failures, [
    { id: 'evt-retry', retry: 2, terminal: false, error: 'NOTIFICATION_PROVIDER_UNCONFIGURED' },
    { id: 'evt-terminal', retry: 5, terminal: true, error: 'NOTIFICATION_PROVIDER_UNCONFIGURED' }
  ]);
});

test('relayOutboxBatch leaves InquiryOutbox unpublished if dispatch throws', async () => {
  let publishedCount = 0;
  const repo: OutboxRepository = {
    async fetchPendingOutboxEvents() { return []; },
    async markOutboxProcessed() {},
    async markOutboxFailed() {},
    async fetchPendingInquiryOutbox() {
      return [{ id: "inq-fail", inquiryId: "inq-9", type: "inquiry.received", payload: {} }];
    },
    async markInquiryOutboxPublished() { publishedCount += 1; }
  };

  const result = await relayOutboxBatch(
    repo,
    createNotificationDispatcher('unconfigured'),
    { batchSize: 10, maxRetries: 3 }
  );

  assert.equal(result.inquiryOutboxPublished, 0);
  assert.equal(result.inquiryOutboxFailed, 1);
  assert.equal(publishedCount, 0);
});

test('sweepExpiredHolds expires stale holds and skips concurrently confirmed ones', async () => {
  const now = new Date("2026-06-01T12:00:00.000Z");
  const statuses = new Map<string, string>([
    ['res-stale', 'AWAITING_PAYMENT'],
    ['res-confirmed-race', 'CONFIRMED']
  ]);

  const repo: HoldExpiryRepository = {
    async findExpiredHolds() {
      return [
        {
          id: 'res-stale',
          referenceNumber: 'EH-1001',
          status: 'AWAITING_PAYMENT',
          holdExpiresAt: new Date("2026-06-01T11:00:00.000Z")
        },
        {
          id: 'res-confirmed-race',
          referenceNumber: 'EH-1002',
          status: 'HELD',
          holdExpiresAt: new Date("2026-06-01T11:30:00.000Z")
        }
      ];
    },
    async expireHoldAtomically(id) {
      const current = statuses.get(id);
      if (current !== 'HELD' && current !== 'AWAITING_PAYMENT') {
        return { expired: false };
      }
      statuses.set(id, 'EXPIRED');
      return { expired: true };
    }
  };

  const summary = await sweepExpiredHolds(repo, { batchSize: 20, now });
  assert.deepEqual(summary, { scanned: 2, expired: 1, skipped: 1 });
  assert.equal(statuses.get('res-stale'), 'EXPIRED');
  assert.equal(statuses.get('res-confirmed-race'), 'CONFIRMED');
});
