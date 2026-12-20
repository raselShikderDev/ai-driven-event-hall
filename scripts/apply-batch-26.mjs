#!/usr/bin/env node
// Save as scripts/apply-batch-26.mjs. Run from the EventHall project root.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknown = args.filter((arg) => arg !== '--dry-run' && arg !== '--force');
if (unknown.length > 0) {
  console.error('Unknown argument(s): ' + unknown.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());

const manifest = new Map([
  [
    'apps/worker/package.json',
    JSON.stringify(
      {
        name: '@eventhall/worker',
        version: '0.1.0',
        private: true,
        scripts: {
          dev: 'tsx watch src/index.ts',
          build: 'tsc -p tsconfig.json',
          typecheck: 'tsc --noEmit -p tsconfig.json',
          test: 'tsx --test test/worker.test.ts',
          start: 'node dist/src/index.js'
        },
        dependencies: {
          '@eventhall/database': '*',
          '@eventhall/shared-types': '*',
          bullmq: '^5.34.0',
          dotenv: '^16.4.7',
          ioredis: '^5.4.2',
          zod: '^3.25.0'
        },
        devDependencies: {
          '@types/node': '^22.13.10',
          tsx: '^4.19.3',
          typescript: '^5.8.0'
        }
      },
      null,
      2
    ) + '\n'
  ],
  [
    'apps/worker/tsconfig.json',
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'CommonJS',
          moduleResolution: 'Node',
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
          forceConsistentCasingInFileNames: true,
          rootDir: '.',
          outDir: 'dist',
          sourceMap: true,
          noUncheckedIndexedAccess: true
        },
        include: ['src/**/*.ts', 'test/**/*.ts']
      },
      null,
      2
    ) + '\n'
  ],
  [
    'apps/worker/src/config.ts',
    [
      "import dotenv from 'dotenv';",
      "import path from 'node:path';",
      "import { z } from 'zod';",
      '',
      "dotenv.config({ path: path.resolve(__dirname, '../../../.env') });",
      '',
      'const WorkerConfigSchema = z.object({',
      "  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),",
      "  REDIS_URL: z.string().min(1).default('redis://localhost:6380'),",
      '  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).max(300000).default(5000),',
      '  HOLD_SWEEP_INTERVAL_MS: z.coerce.number().int().min(5000).max(3600000).default(60000),',
      '  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),',
      '  OUTBOX_MAX_RETRIES: z.coerce.number().int().min(1).max(20).default(5),',
      "  NOTIFICATION_PROVIDER: z.enum(['unconfigured', 'console']).default('unconfigured')",
      '});',
      '',
      'const parsed = WorkerConfigSchema.safeParse(process.env);',
      'if (!parsed.success) {',
      "  throw new Error('Invalid worker configuration: ' + parsed.error.message);",
      '}',
      '',
      'export const workerConfig = {',
      '  environment: parsed.data.NODE_ENV,',
      '  redisUrl: parsed.data.REDIS_URL,',
      '  outboxPollIntervalMs: parsed.data.OUTBOX_POLL_INTERVAL_MS,',
      '  holdSweepIntervalMs: parsed.data.HOLD_SWEEP_INTERVAL_MS,',
      '  outboxBatchSize: parsed.data.OUTBOX_BATCH_SIZE,',
      '  outboxMaxRetries: parsed.data.OUTBOX_MAX_RETRIES,',
      '  notificationProvider: parsed.data.NOTIFICATION_PROVIDER',
      '} as const;',
      ''
    ].join('\n')
  ],
  [
    'apps/worker/src/outbox-relayer.service.ts',
    [
      'export interface OutboxEventRecord {',
      '  id: string;',
      '  aggregateType: string;',
      '  aggregateId: string;',
      '  eventType: string;',
      '  payload: unknown;',
      '  retryCount: number;',
      '}',
      '',
      'export interface InquiryOutboxRecord {',
      '  id: string;',
      '  inquiryId: string;',
      '  type: string;',
      '  payload: unknown;',
      '}',
      '',
      'export interface OutboxRepository {',
      '  fetchPendingOutboxEvents(limit: number): Promise<OutboxEventRecord[]>;',
      '  markOutboxProcessed(id: string, processedAt: Date): Promise<void>;',
      '  markOutboxFailed(',
      '    id: string,',
      '    nextRetryCount: number,',
      '    errorMessage: string,',
      '    terminal: boolean',
      '  ): Promise<void>;',
      '  fetchPendingInquiryOutbox(limit: number): Promise<InquiryOutboxRecord[]>;',
      '  markInquiryOutboxPublished(id: string, publishedAt: Date): Promise<void>;',
      '}',
      '',
      'export interface NotificationDispatchPayload {',
      '  id: string;',
      "  source: 'outbox_events' | 'inquiry_outbox';",
      '  eventType: string;',
      '  payload: unknown;',
      '}',
      '',
      'export interface NotificationDispatcher {',
      '  dispatch(event: NotificationDispatchPayload): Promise<void>;',
      '}',
      '',
      'export interface RelayBatchResult {',
      '  outboxProcessed: number;',
      '  outboxFailed: number;',
      '  inquiryOutboxPublished: number;',
      '  inquiryOutboxFailed: number;',
      '}',
      '',
      'export function createNotificationDispatcher(',
      "  provider: 'unconfigured' | 'console'",
      '): NotificationDispatcher {',
      '  return {',
      '    async dispatch(event: NotificationDispatchPayload): Promise<void> {',
      "      if (provider === 'unconfigured') {",
      "        throw new Error('NOTIFICATION_PROVIDER_UNCONFIGURED');",
      '      }',
      '      console.log(',
      "        '[outbox-console]',",
      '        JSON.stringify({',
      '          id: event.id,',
      '          source: event.source,',
      '          eventType: event.eventType',
      '        })',
      '      );',
      '    }',
      '  };',
      '}',
      '',
      'export async function relayOutboxBatch(',
      '  repository: OutboxRepository,',
      '  dispatcher: NotificationDispatcher,',
      '  options: { batchSize: number; maxRetries: number; now?: Date }',
      '): Promise<RelayBatchResult> {',
      '  const now = options.now ?? new Date();',
      '  const result: RelayBatchResult = {',
      '    outboxProcessed: 0,',
      '    outboxFailed: 0,',
      '    inquiryOutboxPublished: 0,',
      '    inquiryOutboxFailed: 0',
      '  };',
      '',
      '  const outboxEvents = await repository.fetchPendingOutboxEvents(options.batchSize);',
      '  for (const event of outboxEvents) {',
      '    try {',
      '      await dispatcher.dispatch({',
      '        id: event.id,',
      "        source: 'outbox_events',",
      '        eventType: event.eventType,',
      '        payload: event.payload',
      '      });',
      '      await repository.markOutboxProcessed(event.id, now);',
      '      result.outboxProcessed += 1;',
      '    } catch (error) {',
      '      const nextRetryCount = event.retryCount + 1;',
      '      const terminal = nextRetryCount >= options.maxRetries;',
      "      const message = error instanceof Error ? error.message : 'Unknown dispatch error';",
      '      await repository.markOutboxFailed(event.id, nextRetryCount, message.slice(0, 500), terminal);',
      '      result.outboxFailed += 1;',
      '    }',
      '  }',
      '',
      '  const inquiryEvents = await repository.fetchPendingInquiryOutbox(options.batchSize);',
      '  for (const inquiryEvent of inquiryEvents) {',
      '    try {',
      '      await dispatcher.dispatch({',
      '        id: inquiryEvent.id,',
      "        source: 'inquiry_outbox',",
      '        eventType: inquiryEvent.type,',
      '        payload: inquiryEvent.payload',
      '      });',
      '      await repository.markInquiryOutboxPublished(inquiryEvent.id, now);',
      '      result.inquiryOutboxPublished += 1;',
      '    } catch {',
      '      result.inquiryOutboxFailed += 1;',
      '    }',
      '  }',
      '',
      '  return result;',
      '}',
      ''
    ].join('\n')
  ],
  [
    'apps/worker/src/hold-expiry.service.ts',
    [
      'export interface ExpiredHoldCandidate {',
      '  id: string;',
      '  referenceNumber: string;',
      "  status: 'HELD' | 'AWAITING_PAYMENT';",
      '  holdExpiresAt: Date;',
      '}',
      '',
      'export interface HoldExpiryRepository {',
      '  findExpiredHolds(now: Date, limit: number): Promise<ExpiredHoldCandidate[]>;',
      '  expireHoldAtomically(reservationId: string, now: Date): Promise<{ expired: boolean }>;',
      '}',
      '',
      'export interface HoldSweepResult {',
      '  scanned: number;',
      '  expired: number;',
      '  skipped: number;',
      '}',
      '',
      'export async function sweepExpiredHolds(',
      '  repository: HoldExpiryRepository,',
      '  options: { batchSize: number; now?: Date }',
      '): Promise<HoldSweepResult> {',
      '  const now = options.now ?? new Date();',
      '  const candidates = await repository.findExpiredHolds(now, options.batchSize);',
      '  let expired = 0;',
      '  let skipped = 0;',
      '',
      '  for (const candidate of candidates) {',
      '    const outcome = await repository.expireHoldAtomically(candidate.id, now);',
      '    if (outcome.expired) {',
      '      expired += 1;',
      '    } else {',
      '      skipped += 1;',
      '    }',
      '  }',
      '',
      '  return {',
      '    scanned: candidates.length,',
      '    expired,',
      '    skipped',
      '  };',
      '}',
      ''
    ].join('\n')
  ],
  [
    'apps/worker/src/worker-prisma.repository.ts',
    [
      "import { prisma } from '@eventhall/database';",
      "import type { ExpiredHoldCandidate, HoldExpiryRepository } from './hold-expiry.service';",
      "import type { InquiryOutboxRecord, OutboxEventRecord, OutboxRepository } from './outbox-relayer.service';",
      '',
      'export const prismaOutboxRepository: OutboxRepository = {',
      '  async fetchPendingOutboxEvents(limit: number): Promise<OutboxEventRecord[]> {',
      '    const rows = await (prisma as any).outboxEvent.findMany({',
      "      where: { status: 'PENDING' },",
      "      orderBy: { createdAt: 'asc' },",
      '      take: limit,',
      '      select: {',
      '        id: true,',
      '        aggregateType: true,',
      '        aggregateId: true,',
      '        eventType: true,',
      '        payload: true,',
      '        retryCount: true',
      '      }',
      '    });',
      '    return rows;',
      '  },',
      '',
      '  async markOutboxProcessed(id: string, processedAt: Date): Promise<void> {',
      '    await (prisma as any).outboxEvent.update({',
      '      where: { id },',
      '      data: {',
      "        status: 'PROCESSED',",
      '        processedAt,',
      '        lastError: null',
      '      }',
      '    });',
      '  },',
      '',
      '  async markOutboxFailed(',
      '    id: string,',
      '    nextRetryCount: number,',
      '    errorMessage: string,',
      '    terminal: boolean',
      '  ): Promise<void> {',
      '    await (prisma as any).outboxEvent.update({',
      '      where: { id },',
      '      data: {',
      "        status: terminal ? 'FAILED' : 'PENDING',",
      '        retryCount: nextRetryCount,',
      '        lastError: errorMessage',
      '      }',
      '    });',
      '  },',
      '',
      '  async fetchPendingInquiryOutbox(limit: number): Promise<InquiryOutboxRecord[]> {',
      '    const rows = await (prisma as any).inquiryOutbox.findMany({',
      '      where: { publishedAt: null },',
      "      orderBy: { createdAt: 'asc' },",
      '      take: limit,',
      '      select: {',
      '        id: true,',
      '        inquiryId: true,',
      '        type: true,',
      '        payload: true',
      '      }',
      '    });',
      '    return rows;',
      '  },',
      '',
      '  async markInquiryOutboxPublished(id: string, publishedAt: Date): Promise<void> {',
      '    await (prisma as any).inquiryOutbox.update({',
      '      where: { id },',
      '      data: { publishedAt }',
      '    });',
      '  }',
      '};',
      '',
      'export const prismaHoldExpiryRepository: HoldExpiryRepository = {',
      '  async findExpiredHolds(now: Date, limit: number): Promise<ExpiredHoldCandidate[]> {',
      '    const rows = await (prisma as any).reservation.findMany({',
      '      where: {',
      "        status: { in: ['HELD', 'AWAITING_PAYMENT'] },",
      '        holdExpiresAt: { lt: now }',
      '      },',
      "      orderBy: { holdExpiresAt: 'asc' },",
      '      take: limit,',
      '      select: {',
      '        id: true,',
      '        referenceNumber: true,',
      '        status: true,',
      '        holdExpiresAt: true',
      '      }',
      '    });',
      '    return rows;',
      '  },',
      '',
      '  async expireHoldAtomically(reservationId: string, now: Date): Promise<{ expired: boolean }> {',
      '    return await (prisma as any).$transaction(async (tx: any) => {',
      '      const updated = await tx.reservation.updateMany({',
      '        where: {',
      '          id: reservationId,',
      "          status: { in: ['HELD', 'AWAITING_PAYMENT'] },",
      '          holdExpiresAt: { lt: now }',
      '        },',
      "        data: { status: 'EXPIRED' }",
      '      });',
      '',
      '      if (updated.count === 0) {',
      '        return { expired: false };',
      '      }',
      '',
      '      await tx.allocation.updateMany({',
      '        where: { reservationId },',
      '        data: { isActive: false }',
      '      });',
      '',
      '      await tx.auditLog.create({',
      '        data: {',
      "          action: 'RESERVATION_HOLD_EXPIRED',",
      "          entityType: 'RESERVATION',",
      '          entityId: reservationId,',
      '          newData: {',
      "            status: 'EXPIRED',",
      '            expiredAt: now.toISOString()',
      '          },',
      "          reason: 'Hold expired before confirmation; space allocations released'",
      '        }',
      '      });',
      '',
      '      await tx.outboxEvent.create({',
      '        data: {',
      "          aggregateType: 'RESERVATION',",
      '          aggregateId: reservationId,',
      "          eventType: 'reservation.hold_expired',",
      '          payload: {',
      '            reservationId,',
      '            expiredAt: now.toISOString()',
      '          },',
      "          status: 'PENDING'",
      '        }',
      '      });',
      '',
      '      return { expired: true };',
      '    });',
      '  }',
      '};',
      ''
    ].join('\n')
  ],
  [
    'apps/worker/src/index.ts',
    [
      "import { Queue, Worker, type Job } from 'bullmq';",
      "import IORedis from 'ioredis';",
      "import { prisma } from '@eventhall/database';",
      "import { workerConfig } from './config';",
      "import { sweepExpiredHolds } from './hold-expiry.service';",
      "import { createNotificationDispatcher, relayOutboxBatch } from './outbox-relayer.service';",
      "import { prismaHoldExpiryRepository, prismaOutboxRepository } from './worker-prisma.repository';",
      '',
      "const QUEUE_NAME = 'eventhall-background';",
      "const JOB_OUTBOX_RELAY = 'outbox-relay';",
      "const JOB_HOLD_EXPIRY = 'hold-expiry-sweep';",
      '',
      'async function start(): Promise<void> {',
      '  const connection = new IORedis(workerConfig.redisUrl, {',
      '    maxRetriesPerRequest: null',
      '  });',
      '',
      '  const queue = new Queue(QUEUE_NAME, { connection });',
      '  const dispatcher = createNotificationDispatcher(workerConfig.notificationProvider);',
      '',
      '  await queue.upsertJobScheduler(',
      "    'outbox-relay-scheduler',",
      '    { every: workerConfig.outboxPollIntervalMs },',
      '    { name: JOB_OUTBOX_RELAY, data: {} }',
      '  );',
      '',
      '  await queue.upsertJobScheduler(',
      "    'hold-expiry-scheduler',",
      '    { every: workerConfig.holdSweepIntervalMs },',
      '    { name: JOB_HOLD_EXPIRY, data: {} }',
      '  );',
      '',
      '  const worker = new Worker(',
      '    QUEUE_NAME,',
      '    async (job: Job) => {',
      '      if (job.name === JOB_OUTBOX_RELAY) {',
      '        return await relayOutboxBatch(prismaOutboxRepository, dispatcher, {',
      '          batchSize: workerConfig.outboxBatchSize,',
      '          maxRetries: workerConfig.outboxMaxRetries',
      '        });',
      '      }',
      '      if (job.name === JOB_HOLD_EXPIRY) {',
      '        return await sweepExpiredHolds(prismaHoldExpiryRepository, {',
      '          batchSize: workerConfig.outboxBatchSize',
      '        });',
      '      }',
      '      return null;',
      '    },',
      '    { connection, concurrency: 2 }',
      '  );',
      '',
      "  worker.on('failed', (job, error) => {",
      "    console.error('[worker] job failed', job?.name, error.message);",
      '  });',
      '',
      "  console.log('EventHall worker started. Queue:', QUEUE_NAME);",
      '',
      '  let closing = false;',
      '  const shutdown = async (signal: string) => {',
      '    if (closing) return;',
      '    closing = true;',
      "    console.log('Shutting down worker on', signal);",
      '    await worker.close();',
      '    await queue.close();',
      '    await connection.quit();',
      '    await prisma.$disconnect();',
      '  };',
      '',
      "  process.on('SIGINT', () => void shutdown('SIGINT'));",
      "  process.on('SIGTERM', () => void shutdown('SIGTERM'));",
      '}',
      '',
      'start().catch((error) => {',
      "  console.error('Worker startup failed:', error);",
      '  process.exitCode = 1;',
      '});',
      ''
    ].join('\n')
  ],
  [
    'apps/worker/test/worker.test.ts',
    [
      "import assert from 'node:assert/strict';",
      "import test from 'node:test';",
      "import { sweepExpiredHolds, type HoldExpiryRepository } from '../src/hold-expiry.service';",
      'import {',
      '  createNotificationDispatcher,',
      '  relayOutboxBatch,',
      '  type InquiryOutboxRecord,',
      '  type OutboxEventRecord,',
      '  type OutboxRepository',
      "} from '../src/outbox-relayer.service';",
      '',
      "test('relayOutboxBatch processes OutboxEvent and InquiryOutbox once', async () => {",
      '  const outboxRows: OutboxEventRecord[] = [',
      '    {',
      "      id: 'evt-1',",
      "      aggregateType: 'RESERVATION',",
      "      aggregateId: 'res-1',",
      "      eventType: 'reservation.confirmed',",
      "      payload: { reservationId: 'res-1' },",
      '      retryCount: 0',
      '    }',
      '  ];',
      '  const inquiryRows: InquiryOutboxRecord[] = [',
      '    {',
      "      id: 'inq-evt-1',",
      "      inquiryId: 'inq-1',",
      "      type: 'inquiry.received',",
      "      payload: { reference: 'INQ-001' }",
      '    }',
      '  ];',
      '',
      '  const processedIds: string[] = [];',
      '  const publishedInquiryIds: string[] = [];',
      '  const dispatched: string[] = [];',
      '',
      '  const repo: OutboxRepository = {',
      '    async fetchPendingOutboxEvents() { return outboxRows; },',
      '    async markOutboxProcessed(id) { processedIds.push(id); },',
      '    async markOutboxFailed() {},',
      '    async fetchPendingInquiryOutbox() { return inquiryRows; },',
      '    async markInquiryOutboxPublished(id) { publishedInquiryIds.push(id); }',
      '  };',
      '',
      '  const result = await relayOutboxBatch(',
      '    repo,',
      '    {',
      '      async dispatch(event) {',
      '        dispatched.push(event.id);',
      '      }',
      '    },',
      '    { batchSize: 10, maxRetries: 5 }',
      '  );',
      '',
      '  assert.equal(result.outboxProcessed, 1);',
      '  assert.equal(result.outboxFailed, 0);',
      '  assert.equal(result.inquiryOutboxPublished, 1);',
      "  assert.deepEqual(processedIds, ['evt-1']);",
      "  assert.deepEqual(publishedInquiryIds, ['inq-evt-1']);",
      "  assert.deepEqual(dispatched, ['evt-1', 'inq-evt-1']);",
      '});',
      '',
      "test('relayOutboxBatch tracks retries and marks FAILED at maxRetries', async () => {",
      '  const failures: Array<{ id: string; retry: number; terminal: boolean; error: string }> = [];',
      '  const repo: OutboxRepository = {',
      '    async fetchPendingOutboxEvents() {',
      '      return [',
      '        {',
      "          id: 'evt-retry',",
      "          aggregateType: 'RESERVATION',",
      "          aggregateId: 'res-2',",
      "          eventType: 'reservation.confirmed',",
      '          payload: {},',
      '          retryCount: 1',
      '        },',
      '        {',
      "          id: 'evt-terminal',",
      "          aggregateType: 'RESERVATION',",
      "          aggregateId: 'res-3',",
      "          eventType: 'reservation.confirmed',",
      '          payload: {},',
      '          retryCount: 4',
      '        }',
      '      ];',
      '    },',
      '    async markOutboxProcessed() {},',
      '    async markOutboxFailed(id, retry, error, terminal) {',
      '      failures.push({ id, retry, terminal, error });',
      '    },',
      '    async fetchPendingInquiryOutbox() { return []; },',
      '    async markInquiryOutboxPublished() {}',
      '  };',
      '',
      '  const result = await relayOutboxBatch(',
      '    repo,',
      "    createNotificationDispatcher('unconfigured'),",
      '    { batchSize: 10, maxRetries: 5 }',
      '  );',
      '',
      '  assert.equal(result.outboxProcessed, 0);',
      '  assert.equal(result.outboxFailed, 2);',
      '  assert.deepEqual(failures, [',
      "    { id: 'evt-retry', retry: 2, terminal: false, error: 'NOTIFICATION_PROVIDER_UNCONFIGURED' },",
      "    { id: 'evt-terminal', retry: 5, terminal: true, error: 'NOTIFICATION_PROVIDER_UNCONFIGURED' }",
      '  ]);',
      '});',
      '',
      "test('relayOutboxBatch leaves InquiryOutbox unpublished if dispatch throws', async () => {",
      '  let publishedCount = 0;',
      '  const repo: OutboxRepository = {',
      '    async fetchPendingOutboxEvents() { return []; },',
      '    async markOutboxProcessed() {},',
      '    async markOutboxFailed() {},',
      '    async fetchPendingInquiryOutbox() {',
      '      return [{ id: "inq-fail", inquiryId: "inq-9", type: "inquiry.received", payload: {} }];',
      '    },',
      '    async markInquiryOutboxPublished() { publishedCount += 1; }',
      '  };',
      '',
      '  const result = await relayOutboxBatch(',
      '    repo,',
      "    createNotificationDispatcher('unconfigured'),",
      '    { batchSize: 10, maxRetries: 3 }',
      '  );',
      '',
      '  assert.equal(result.inquiryOutboxPublished, 0);',
      '  assert.equal(result.inquiryOutboxFailed, 1);',
      '  assert.equal(publishedCount, 0);',
      '});',
      '',
      "test('sweepExpiredHolds expires stale holds and skips concurrently confirmed ones', async () => {",
      '  const now = new Date("2026-06-01T12:00:00.000Z");',
      '  const statuses = new Map<string, string>([',
      "    ['res-stale', 'AWAITING_PAYMENT'],",
      "    ['res-confirmed-race', 'CONFIRMED']",
      '  ]);',
      '',
      '  const repo: HoldExpiryRepository = {',
      '    async findExpiredHolds() {',
      '      return [',
      '        {',
      "          id: 'res-stale',",
      "          referenceNumber: 'EH-1001',",
      "          status: 'AWAITING_PAYMENT',",
      '          holdExpiresAt: new Date("2026-06-01T11:00:00.000Z")',
      '        },',
      '        {',
      "          id: 'res-confirmed-race',",
      "          referenceNumber: 'EH-1002',",
      "          status: 'HELD',",
      '          holdExpiresAt: new Date("2026-06-01T11:30:00.000Z")',
      '        }',
      '      ];',
      '    },',
      '    async expireHoldAtomically(id) {',
      '      const current = statuses.get(id);',
      "      if (current !== 'HELD' && current !== 'AWAITING_PAYMENT') {",
      '        return { expired: false };',
      '      }',
      "      statuses.set(id, 'EXPIRED');",
      '      return { expired: true };',
      '    }',
      '  };',
      '',
      '  const summary = await sweepExpiredHolds(repo, { batchSize: 20, now });',
      '  assert.deepEqual(summary, { scanned: 2, expired: 1, skipped: 1 });',
      "  assert.equal(statuses.get('res-stale'), 'EXPIRED');",
      "  assert.equal(statuses.get('res-confirmed-race'), 'CONFIRMED');",
      '});',
      ''
    ].join('\n')
  ]
]);

function insideRoot(target) {
  const rel = path.relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function resolveSafe(relativePath) {
  if (!relativePath || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw new Error('Absolute or invalid path forbidden: ' + relativePath);
  }
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Traversal or ambiguous path forbidden: ' + relativePath);
  }
  const target = path.resolve(root, ...parts);
  if (!insideRoot(target)) {
    throw new Error('Target escapes project root: ' + relativePath);
  }
  let ancestor = path.dirname(target);
  while (!fs.existsSync(ancestor)) {
    const next = path.dirname(ancestor);
    if (next === ancestor) break;
    ancestor = next;
  }
  const realAncestor = fs.realpathSync(ancestor);
  if (realAncestor !== root && !insideRoot(realAncestor)) {
    throw new Error('Parent symlink escapes project root: ' + relativePath);
  }
  return target;
}

function uniqueBackupPath(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = target + '.bak-' + stamp + '-' + suffix;
    suffix += 1;
  }
  return candidate;
}

function main() {
  if (!fs.existsSync(path.join(root, 'package.json')) || !fs.existsSync(path.join(root, 'packages/database/prisma/schema.prisma'))) {
    throw new Error('Run this script from the EventHall project root.');
  }

  const targets = [...manifest.entries()].map(([relativePath, contents]) => ({
    relativePath,
    target: resolveSafe(relativePath),
    contents
  }));

  console.log('EventHall Batch 26 targets (' + targets.length + ') from ' + root + ':');
  for (const item of targets) {
    console.log('  ' + item.relativePath + ' — ' + (fs.existsSync(item.target) ? 'exists' : 'new'));
  }

  const nonFiles = targets.filter(
    (item) => fs.existsSync(item.target) && (!fs.lstatSync(item.target).isFile() || fs.lstatSync(item.target).isSymbolicLink())
  );
  if (nonFiles.length > 0) {
    throw new Error('Refusing to overwrite non-regular file or symlink: ' + nonFiles.map((i) => i.relativePath).join(', '));
  }

  const existing = targets.filter((item) => fs.existsSync(item.target));
  if (existing.length > 0 && !force) {
    throw new Error(
      'Existing targets found; stopped without writing. Use --force to back them up first: ' +
        existing.map((i) => i.relativePath).join(', ')
    );
  }

  const backups = existing.map((item) => ({
    ...item,
    backup: uniqueBackupPath(item.target)
  }));

  if (dryRun) {
    if (force && backups.length > 0) {
      console.log('Backups that --force would create:');
      for (const item of backups) {
        console.log('  ' + item.relativePath + ' -> ' + path.relative(root, item.backup));
      }
    }
    console.log('[DRY RUN] No files written.');
    return;
  }

  for (const item of backups) {
    fs.copyFileSync(item.target, item.backup, fs.constants.COPYFILE_EXCL);
    console.log('Backup: ' + item.relativePath + ' -> ' + path.relative(root, item.backup));
  }

  for (const item of targets) {
    fs.mkdirSync(path.dirname(item.target), { recursive: true });
    fs.writeFileSync(item.target, item.contents, { encoding: 'utf8', flag: force ? 'w' : 'wx' });
    console.log('Wrote: ' + item.relativePath);
  }

  console.log('Batch 26 files written successfully.');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}