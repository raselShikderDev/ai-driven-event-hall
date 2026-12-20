import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const WorkerConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6380'),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).max(300000).default(5000),
  HOLD_SWEEP_INTERVAL_MS: z.coerce.number().int().min(5000).max(3600000).default(60000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  OUTBOX_MAX_RETRIES: z.coerce.number().int().min(1).max(20).default(5),
  NOTIFICATION_PROVIDER: z.enum(['unconfigured', 'console']).default('unconfigured')
});

const parsed = WorkerConfigSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error('Invalid worker configuration: ' + parsed.error.message);
}

export const workerConfig = {
  environment: parsed.data.NODE_ENV,
  redisUrl: parsed.data.REDIS_URL,
  outboxPollIntervalMs: parsed.data.OUTBOX_POLL_INTERVAL_MS,
  holdSweepIntervalMs: parsed.data.HOLD_SWEEP_INTERVAL_MS,
  outboxBatchSize: parsed.data.OUTBOX_BATCH_SIZE,
  outboxMaxRetries: parsed.data.OUTBOX_MAX_RETRIES,
  notificationProvider: parsed.data.NOTIFICATION_PROVIDER
} as const;
