#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknownArgs = args.filter((arg) => !['--dry-run', '--force'].includes(arg));
if (unknownArgs.length > 0) {
  console.error('Unknown argument(s): ' + unknownArgs.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());

const manifest = new Map([
  [
    'packages/shared-types/src/calendar.ts',
    `import { z } from 'zod';
import { ReservationStatusEnum } from './inquiries';

export const CalendarQuerySchema = z.object({
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true }),
  spaceId: z.string().uuid().optional()
}).strict();

export const CalendarEventSchema = z.object({
  id: z.string().uuid(),
  reservationId: z.string().uuid(),
  referenceNumber: z.string().min(1),
  spaceId: z.string().uuid(),
  spaceName: z.string().min(1),
  spaceSlug: z.string().min(1),
  start: z.string().datetime(),
  end: z.string().datetime(),
  bufferStart: z.string().datetime(),
  bufferEnd: z.string().datetime(),
  status: z.enum(['HELD', 'AWAITING_PAYMENT', 'CONFIRMED', 'CANCELED', 'COMPLETED', 'EXPIRED']),
  customerName: z.string().min(1),
  customerEmail: z.string().email(),
  guestCount: z.number().int().nonnegative()
}).strict();

export const CalendarResponseSchema = z.object({
  events: z.array(CalendarEventSchema),
  turnaroundMinutes: z.number().int().nonnegative()
}).strict();

export type CalendarQuery = z.infer<typeof CalendarQuerySchema>;
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;
export type CalendarResponse = z.infer<typeof CalendarResponseSchema>;
`
  ],
  [
    'apps/api/src/modules/operations/calendar.service.ts',
    `import { prisma } from '@eventhall/database';
import {
  CalendarQuerySchema,
  CalendarResponseSchema,
  type CalendarEvent,
  type CalendarResponse
} from '@eventhall/shared-types';
import { readTurnaroundMinutes } from '../spaces/spaces.service';

export interface CalendarEventRow {
  allocationId: string;
  reservationId: string;
  referenceNumber: string;
  spaceId: string;
  spaceName: string;
  spaceSlug: string;
  startTime: Date;
  endTime: Date;
  status: 'HELD' | 'AWAITING_PAYMENT' | 'CONFIRMED' | 'CANCELED' | 'COMPLETED' | 'EXPIRED';
  customerName: string;
  customerEmail: string;
  guestCount: number;
}

export interface CalendarRepository {
  findAllocationsInWindow(
    windowStart: Date,
    windowEnd: Date,
    spaceId?: string
  ): Promise<CalendarEventRow[]>;
}

export const prismaCalendarRepository: CalendarRepository = {
  async findAllocationsInWindow(windowStart: Date, windowEnd: Date, spaceId?: string): Promise<CalendarEventRow[]> {
    const whereClause: any = {
      startTime: { lt: windowEnd },
      endTime: { gt: windowStart },
      isActive: true
    };
    if (spaceId) {
      whereClause.spaceId = spaceId;
    }

    const rows = await (prisma as any).allocation.findMany({
      where: whereClause,
      include: {
        space: {
          select: { id: true, name: true, slug: true }
        },
        reservation: {
          include: {
            customer: {
              select: { fullName: true, email: true }
            }
          }
        }
      },
      orderBy: { startTime: 'asc' }
    });

    return rows.map((r: any) => ({
      allocationId: r.id,
      reservationId: r.reservation.id,
      referenceNumber: r.reservation.referenceNumber,
      spaceId: r.space.id,
      spaceName: r.space.name,
      spaceSlug: r.space.slug,
      startTime: r.startTime,
      endTime: r.endTime,
      status: r.reservation.status,
      customerName: r.reservation.customer.fullName,
      customerEmail: r.reservation.customer.email,
      guestCount: 0
    }));
  }
};

export async function getOperationsCalendarEvents(
  repository: CalendarRepository,
  rawQuery: unknown,
  env: NodeJS.ProcessEnv = process.env
): Promise<CalendarResponse> {
  const query = CalendarQuerySchema.parse(rawQuery);
  const start = new Date(query.start);
  const end = new Date(query.end);

  if (end.getTime() <= start.getTime()) {
    throw new Error('INVALID_DATE_RANGE');
  }

  const turnaround = readTurnaroundMinutes(env);
  const bufferMs = turnaround.minutes * 60 * 1000;

  const rows = await repository.findAllocationsInWindow(start, end, query.spaceId);

  const events: CalendarEvent[] = rows.map((row) => {
    const bufferStart = new Date(row.startTime.getTime() - bufferMs);
    const bufferEnd = new Date(row.endTime.getTime() + bufferMs);

    return {
      id: row.allocationId,
      reservationId: row.reservationId,
      referenceNumber: row.referenceNumber,
      spaceId: row.spaceId,
      spaceName: row.spaceName,
      spaceSlug: row.spaceSlug,
      start: row.startTime.toISOString(),
      end: row.endTime.toISOString(),
      bufferStart: bufferStart.toISOString(),
      bufferEnd: bufferEnd.toISOString(),
      status: row.status,
      customerName: row.customerName,
      customerEmail: row.customerEmail,
      guestCount: row.guestCount
    };
  });

  return CalendarResponseSchema.parse({
    events,
    turnaroundMinutes: turnaround.minutes
  });
}
`
  ],
  [
    'apps/api/src/modules/operations/calendar.routes.ts',
    `import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAuth, requireRole } from '../auth/auth.middleware';
import {
  getOperationsCalendarEvents,
  prismaCalendarRepository,
  type CalendarRepository
} from './calendar.service';

const ALLOWED_OPERATIONS_ROLES = [
  'SUPER_ADMIN',
  'VENUE_MANAGER',
  'COORDINATOR',
  'OPERATIONS',
  'FINANCE'
] as const;

export function createOperationsCalendarRouter(repo: CalendarRepository = prismaCalendarRepository): Router {
  const router = Router();
  router.use(requireAuth);
  router.use(requireRole(ALLOWED_OPERATIONS_ROLES as any));

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getOperationsCalendarEvents(repo, req.query);
      res.status(200).json(data);
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: err.message }
        });
        return;
      }
      if (err.message === 'INVALID_DATE_RANGE') {
        res.status(400).json({
          error: { code: 'INVALID_DATE_RANGE', message: 'end timestamp must be after start timestamp.' }
        });
        return;
      }
      next(err);
    }
  });

  return router;
}

export const operationsCalendarRouter = createOperationsCalendarRouter();
`
  ],
  [
    'apps/api/test/calendar.test.ts',
    `import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { signToken } from '../src/modules/auth/auth.service';
import { createOperationsCalendarRouter } from '../src/modules/operations/calendar.routes';
import type { CalendarRepository, CalendarEventRow } from '../src/modules/operations/calendar.service';

const coordinatorToken = signToken({
  sub: '99999999-9999-4999-8999-999999999991',
  email: 'staff@eventhall.local',
  role: 'COORDINATOR',
  fullName: 'Event Coordinator'
});

const customerToken = signToken({
  sub: '99999999-9999-4999-8999-999999999992',
  email: 'cust@example.com',
  role: 'CUSTOMER',
  fullName: 'Normal Customer'
});

const mockRow: CalendarEventRow = {
  allocationId: '88888888-8888-4888-8888-888888888881',
  reservationId: '77777777-7777-4777-8777-777777777771',
  referenceNumber: 'EVT-2026-001',
  spaceId: '11111111-1111-4111-8111-111111111111',
  spaceName: 'Grand Ballroom',
  spaceSlug: 'grand-ballroom',
  startTime: new Date('2026-07-15T14:00:00.000Z'),
  endTime: new Date('2026-07-15T22:00:00.000Z'),
  status: 'CONFIRMED',
  customerName: 'Alice Johnson',
  customerEmail: 'alice@example.com',
  guestCount: 150
};

function appWithCalendarRepo(repo: CalendarRepository) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/operations/calendar', createOperationsCalendarRouter(repo));
  return app;
}

test('GET /api/v1/operations/calendar rejects unauthenticated requests with 401', async () => {
  const app = appWithCalendarRepo({ async findAllocationsInWindow() { return []; } });
  const res = await request(app).get('/api/v1/operations/calendar');
  assert.equal(res.status, 401);
});

test('GET /api/v1/operations/calendar forbids CUSTOMER with 403', async () => {
  const app = appWithCalendarRepo({ async findAllocationsInWindow() { return []; } });
  const res = await request(app)
    .get('/api/v1/operations/calendar')
    .set('Authorization', 'Bearer ' + customerToken);
  assert.equal(res.status, 403);
});

test('GET /api/v1/operations/calendar returns events with calculated turnaround buffers', async () => {
  const previous = process.env.VENUE_TURNAROUND_MINUTES;
  process.env.VENUE_TURNAROUND_MINUTES = '60';

  try {
    const app = appWithCalendarRepo({
      async findAllocationsInWindow() { return [mockRow]; }
    });

    const res = await request(app)
      .get('/api/v1/operations/calendar?start=2026-07-15T00:00:00.000Z&end=2026-07-16T00:00:00.000Z')
      .set('Authorization', 'Bearer ' + coordinatorToken);

    assert.equal(res.status, 200);
    assert.equal(res.body.events.length, 1);
    assert.equal(res.body.turnaroundMinutes, 60);

    const event = res.body.events[0];
    assert.equal(event.referenceNumber, 'EVT-2026-001');
    assert.equal(event.start, '2026-07-15T14:00:00.000Z');
    assert.equal(event.end, '2026-07-15T22:00:00.000Z');
    assert.equal(event.bufferStart, '2026-07-15T13:00:00.000Z'); // -60m
    assert.equal(event.bufferEnd, '2026-07-15T23:00:00.000Z');   // +60m
    assert.equal(event.customerName, 'Alice Johnson');
  } finally {
    if (previous === undefined) delete process.env.VENUE_TURNAROUND_MINUTES;
    else process.env.VENUE_TURNAROUND_MINUTES = previous;
  }
});

test('calendar query rejects invalid date formats with 400', async () => {
  const app = appWithCalendarRepo({ async findAllocationsInWindow() { return []; } });
  const res = await request(app)
    .get('/api/v1/operations/calendar?start=not-a-date&end=bad')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('calendar query rejects end date before start date with 400', async () => {
  const app = appWithCalendarRepo({ async findAllocationsInWindow() { return []; } });
  const res = await request(app)
    .get('/api/v1/operations/calendar?start=2026-07-16T00:00:00.000Z&end=2026-07-15T00:00:00.000Z')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'INVALID_DATE_RANGE');
});

test('calendar query passes spaceId filter to repository', async () => {
  let queriedSpaceId: string | undefined;
  const app = appWithCalendarRepo({
    async findAllocationsInWindow(_start, _end, spaceId) {
      queriedSpaceId = spaceId;
      return [];
    }
  });

  const res = await request(app)
    .get('/api/v1/operations/calendar?start=2026-07-15T00:00:00.000Z&end=2026-07-16T00:00:00.000Z&spaceId=11111111-1111-4111-8111-111111111111')
    .set('Authorization', 'Bearer ' + coordinatorToken);

  assert.equal(res.status, 200);
  assert.equal(queriedSpaceId, '11111111-1111-4111-8111-111111111111');
});
`
  ]
]);

function insideRoot(target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function resolveTarget(relativePath) {
  const parts = relativePath.split(/[\\/]+/);
  const target = path.resolve(root, ...parts);
  if (!insideRoot(target)) throw new Error('Target escapes project root: ' + relativePath);
  return target;
}

function backupName(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = target + '.bak-' + stamp + '-' + String(suffix++);
  }
  return candidate;
}

function patchSharedTypesIndex(content) {
  if (content.includes("from './calendar'")) return content;
  return content.trimEnd() + "\nexport * from './calendar';\n";
}

function patchApp(content) {
  if (content.includes('operationsCalendarRouter')) return content;
  let updated = content.replace(
    "import { portalPaymentsRouter } from './modules/payments/payments.routes';",
    "import { portalPaymentsRouter } from './modules/payments/payments.routes';\nimport { operationsCalendarRouter } from './modules/operations/calendar.routes';"
  );
  updated = updated.replace(
    "app.use('/api/v1/portal/me/payments', portalPaymentsRouter);",
    "app.use('/api/v1/portal/me/payments', portalPaymentsRouter);\napp.use('/api/v1/operations/calendar', operationsCalendarRouter);"
  );
  return updated;
}

function patchWebhookService(content) {
  if (content.includes('ALLOCATION_CONFLICT_DETECTED')) return content;
  return content.replace(
    `      // 4. Activate allocations
      await tx.allocation.updateMany({
        where: { reservationId: params.reservationId },
        data: { isActive: true }
      });`,
    `      // 4. Activate allocations with database exclusion conflict protection
      try {
        await tx.allocation.updateMany({
          where: { reservationId: params.reservationId },
          data: { isActive: true }
        });
      } catch (err: any) {
        if (err.code === 'P2002' || err.code === 'P2034' || err.message?.includes('exclusion') || err.message?.includes('overlap')) {
          await tx.auditLog.create({
            data: {
              action: 'PAYMENT_EXCEPTION_UNCONFIRMED',
              entityType: 'RESERVATION',
              entityId: params.reservationId,
              newData: { error: err.message, paymentId: params.paymentId },
              reason: 'Allocation GiST exclusion conflict detected during confirmation; double-booking prevented'
            }
          });
          return { action: 'PAYMENT_EXCEPTION_UNCONFIRMED' };
        }
        throw err;
      }`
  );
}

function patchPackageJson(content) {
  const pkg = JSON.parse(content);
  if (!pkg.scripts.test.includes('test/calendar.test.ts')) {
    pkg.scripts.test += ' test/calendar.test.ts';
  }
  return JSON.stringify(pkg, null, 2) + '\n';
}

function main() {
  const created = [...manifest.keys()].map((r) => [r, resolveTarget(r)]);
  const patches = [
    ['packages/shared-types/src/index.ts', resolveTarget('packages/shared-types/src/index.ts'), patchSharedTypesIndex],
    ['apps/api/src/app.ts', resolveTarget('apps/api/src/app.ts'), patchApp],
    ['apps/api/src/modules/payments/stripe-webhook.service.ts', resolveTarget('apps/api/src/modules/payments/stripe-webhook.service.ts'), patchWebhookService],
    ['apps/api/package.json', resolveTarget('apps/api/package.json'), patchPackageJson]
  ];

  console.log('EventHall Batch 18 targets from ' + root + ':');
  for (const [r, t] of created) console.log('  ' + r + ' — ' + (fs.existsSync(t) ? 'exists' : 'new'));
  for (const [r, t] of patches) console.log('  ' + r + ' — patch ' + (fs.existsSync(t) ? 'existing' : 'MISSING'));

  const conflicts = created.filter(([, t]) => fs.existsSync(t));
  if ((conflicts.length > 0 || patches.length > 0) && !force) {
    console.error('Batch targets exist/require patches. Re-run with --force.');
    process.exitCode = 1;
    return;
  }

  const backups = [
    ...conflicts.map(([r, t]) => [r, t, backupName(t)]),
    ...patches.map(([r, t]) => [r, t, backupName(t)])
  ];

  if (dryRun) {
    console.log('[DRY RUN] Backups that --force would create:');
    for (const [r, , b] of backups) console.log('  ' + r + ' -> ' + path.relative(root, b));
    console.log('[DRY RUN] No files written.');
    return;
  }

  for (const [r, t, b] of backups) {
    fs.copyFileSync(t, b);
    console.log('Backup: ' + r + ' -> ' + path.relative(root, b));
  }

  for (const [r, t] of created) {
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.writeFileSync(t, manifest.get(r), 'utf8');
    console.log('Wrote: ' + r);
  }

  for (const [r, t, patch] of patches) {
    const original = fs.readFileSync(t, 'utf8');
    fs.writeFileSync(t, patch(original), 'utf8');
    console.log('Patched: ' + r);
  }

  console.log('Batch 18 written successfully.');
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}