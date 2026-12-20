import { Queue, Worker, type Job } from 'bullmq';
import IORedis from 'ioredis';
import { prisma } from '@eventhall/database';
import { workerConfig } from './config';
import { sweepExpiredHolds } from './hold-expiry.service';
import { createNotificationDispatcher } from './outbox-relayer.service';
import { getNotificationPolicy, relayIfNotificationsConfigured } from './notification-policy';
import { prismaHoldExpiryRepository, prismaOutboxRepository } from './worker-prisma.repository';

const QUEUE_NAME = 'eventhall-background';
const JOB_OUTBOX_RELAY = 'outbox-relay';
const JOB_HOLD_EXPIRY = 'hold-expiry-sweep';

async function start(): Promise<void> {
  const connection = new IORedis(workerConfig.redisUrl, {
    maxRetriesPerRequest: null
  });

  const queue = new Queue(QUEUE_NAME, { connection });
  const dispatcher = createNotificationDispatcher(workerConfig.notificationProvider);
  const notificationPolicy = getNotificationPolicy(workerConfig.notificationProvider, workerConfig.environment);

  if (notificationPolicy.enabled) {
    await queue.upsertJobScheduler(
      'outbox-relay-scheduler',
      { every: workerConfig.outboxPollIntervalMs },
      { name: JOB_OUTBOX_RELAY, data: {} }
    );
  } else {
    console.warn('[worker] outbox relay disabled: ' + notificationPolicy.reason + '; hold sweep remains scheduled.');
  }

  await queue.upsertJobScheduler(
    'hold-expiry-scheduler',
    { every: workerConfig.holdSweepIntervalMs },
    { name: JOB_HOLD_EXPIRY, data: {} }
  );

  const worker = new Worker(
    QUEUE_NAME,
    async (job: Job) => {
      if (job.name === JOB_OUTBOX_RELAY) {
        return await relayIfNotificationsConfigured(prismaOutboxRepository, dispatcher, {
          batchSize: workerConfig.outboxBatchSize,
          maxRetries: workerConfig.outboxMaxRetries
        }, notificationPolicy);
      }
      if (job.name === JOB_HOLD_EXPIRY) {
        return await sweepExpiredHolds(prismaHoldExpiryRepository, {
          batchSize: workerConfig.outboxBatchSize
        });
      }
      return null;
    },
    { connection, concurrency: 2 }
  );

  worker.on('failed', (job, error) => {
    console.error('[worker] job failed', job?.name, error.message);
  });

  console.log('EventHall worker started. Queue:', QUEUE_NAME);

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log('Shutting down worker on', signal);
    await worker.close();
    await queue.close();
    await connection.quit();
    await prisma.$disconnect();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

start().catch((error) => {
  console.error('Worker startup failed:', error);
  process.exitCode = 1;
});
