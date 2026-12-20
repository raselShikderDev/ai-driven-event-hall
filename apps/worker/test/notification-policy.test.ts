import assert from 'node:assert/strict';
import test from 'node:test';
import { getNotificationPolicy, relayIfNotificationsConfigured } from '../src/notification-policy';
import type { OutboxRepository } from '../src/outbox-relayer.service';

test('unconfigured provider never fetches or advances either outbox', async () => {
  let calls = 0;
  const repository: OutboxRepository = {
    async fetchPendingOutboxEvents() { calls += 1; return []; },
    async markOutboxProcessed() { calls += 1; },
    async markOutboxFailed() { calls += 1; },
    async fetchPendingInquiryOutbox() { calls += 1; return []; },
    async markInquiryOutboxPublished() { calls += 1; }
  };
  const policy = getNotificationPolicy('unconfigured', 'development');
  const result = await relayIfNotificationsConfigured(
    repository,
    { async dispatch() { throw new Error('Must not dispatch'); } },
    { batchSize: 10, maxRetries: 5 },
    policy
  );
  assert.deepEqual(result, { skipped: true, reason: 'NOTIFICATION_PROVIDER_UNCONFIGURED' });
  assert.equal(calls, 0);
});

test('console provider is disabled in production, including stale scheduled jobs', async () => {
  let called = false;
  const repository: OutboxRepository = {
    async fetchPendingOutboxEvents() { called = true; throw new Error('Unexpected query'); },
    async markOutboxProcessed() { called = true; },
    async markOutboxFailed() { called = true; },
    async fetchPendingInquiryOutbox() { called = true; return []; },
    async markInquiryOutboxPublished() { called = true; }
  };
  const policy = getNotificationPolicy('console', 'production');
  assert.equal(policy.enabled, false);
  const result = await relayIfNotificationsConfigured(
    repository,
    { async dispatch() { throw new Error('Unexpected dispatch'); } },
    { batchSize: 10, maxRetries: 5 },
    policy
  );
  assert.deepEqual(result, { skipped: true, reason: 'CONSOLE_DELIVERY_FORBIDDEN_IN_PRODUCTION' });
  assert.equal(called, false);
});

test('explicit console mode in development may relay a test event', async () => {
  let processed = 0;
  let dispatched = 0;
  const repository: OutboxRepository = {
    async fetchPendingOutboxEvents() {
      return [{ id: 'evt-test', aggregateType: 'TEST', aggregateId: 'test', eventType: 'test.event', payload: {}, retryCount: 0 }];
    },
    async markOutboxProcessed() { processed += 1; },
    async markOutboxFailed() { throw new Error("Unexpected failure"); },
    async fetchPendingInquiryOutbox() { return []; },
    async markInquiryOutboxPublished() {}
  };
  const result = await relayIfNotificationsConfigured(
    repository,
    { async dispatch() { dispatched += 1; } },
    { batchSize: 10, maxRetries: 5 },
    getNotificationPolicy('console', 'development')
  );
  assert.equal(dispatched, 1);
  assert.equal(processed, 1);
  assert.equal("skipped" in result, false);
});
