#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknownArgs = args.filter((arg) => arg !== '--dry-run' && arg !== '--force');
if (unknownArgs.length > 0) {
  console.error('Unknown argument(s): ' + unknownArgs.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
if (!fs.existsSync(path.join(root, 'apps', 'api', 'src', 'app.ts'))) {
  console.error('Run this from the EventHall project root. apps/api/src/app.ts was not found.');
  process.exit(1);
}

const spacesTypes = `import { z } from 'zod';

export const SpaceSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  slug: z.string().min(1),
  capacitySeated: z.number().int().nonnegative(),
  capacityStanding: z.number().int().nonnegative(),
  basePriceCents: z.number().int().nonnegative(),
  isActive: z.boolean()
}).strict();

export const SpaceListResponseSchema = z.object({
  spaces: z.array(SpaceSchema)
}).strict();

export const AvailabilityQuerySchema = z.object({
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true })
}).strict();

export const AvailabilityResponseSchema = z.object({
  available: z.boolean(),
  reason: z.enum(['open', 'overlap']),
  turnaroundPolicy: z.enum(['unset', 'configured']),
  turnaroundMinutes: z.number().int().nonnegative()
}).strict();

export type Space = z.infer<typeof SpaceSchema>;
export type SpaceListResponse = z.infer<typeof SpaceListResponseSchema>;
export type AvailabilityQuery = z.infer<typeof AvailabilityQuerySchema>;
export type AvailabilityResponse = z.infer<typeof AvailabilityResponseSchema>;
`;

const spacesService = `import { prisma } from '@eventhall/database';

export interface AllocationWindow {
  startTime: Date;
  endTime: Date;
}

export interface SpaceRecord {
  id: string;
  name: string;
  slug: string;
  capacitySeated: number;
  capacityStanding: number;
  basePriceCents: number;
  isActive: boolean;
}

export interface SpacesRepository {
  listActiveSpaces(): Promise<SpaceRecord[]>;
  findActiveSpaceBySlug(slug: string): Promise<SpaceRecord | null>;
  listActiveAllocations(spaceId: string): Promise<AllocationWindow[]>;
}

const SPACE_SELECT = {
  id: true,
  name: true,
  slug: true,
  capacitySeated: true,
  capacityStanding: true,
  basePriceCents: true,
  isActive: true
} as const;

const SAFETY_CAP_MINUTES = 10080;

export function readTurnaroundMinutes(env: NodeJS.ProcessEnv = process.env): {
  minutes: number;
  policy: 'unset' | 'configured';
} {
  const raw = env.VENUE_TURNAROUND_MINUTES;
  if (raw === undefined || raw.trim() === '') {
    return { minutes: 0, policy: 'unset' };
  }
  const digitsOnly = raw.trim().split('').every((char) => char >= '0' && char <= '9');
  if (!digitsOnly) {
    throw new Error('VENUE_TURNAROUND_MINUTES must be a whole number of minutes when set.');
  }
  const minutes = Number(raw.trim());
  if (minutes > SAFETY_CAP_MINUTES) {
    throw new Error('VENUE_TURNAROUND_MINUTES exceeds the 10080 minute safety cap.');
  }
  return { minutes, policy: 'configured' };
}

export function windowsOverlap(
  requestedStart: Date,
  requestedEnd: Date,
  existingStart: Date,
  existingEnd: Date,
  turnaroundMinutes: number
): boolean {
  const bufferMs = turnaroundMinutes * 60 * 1000;
  const blockedStart = existingStart.getTime() - bufferMs;
  const blockedEnd = existingEnd.getTime() + bufferMs;
  return requestedStart.getTime() < blockedEnd && requestedEnd.getTime() > blockedStart;
}

export async function checkAvailability(
  repository: SpacesRepository,
  slug: string,
  start: Date,
  end: Date,
  env: NodeJS.ProcessEnv = process.env
): Promise<
  | { status: 'not_found' }
  | { status: 'invalid_range' }
  | {
      status: 'ok';
      available: boolean;
      reason: 'open' | 'overlap';
      turnaroundPolicy: 'unset' | 'configured';
      turnaroundMinutes: number;
    }
> {
  if (
    !(start instanceof Date) ||
    !(end instanceof Date) ||
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    end.getTime() <= start.getTime()
  ) {
    return { status: 'invalid_range' };
  }

  const space = await repository.findActiveSpaceBySlug(slug);
  if (!space) return { status: 'not_found' };

  const turnaround = readTurnaroundMinutes(env);
  const allocations = await repository.listActiveAllocations(space.id);
  const overlap = allocations.some((item) =>
    windowsOverlap(start, end, item.startTime, item.endTime, turnaround.minutes)
  );

  return {
    status: 'ok',
    available: !overlap,
    reason: overlap ? 'overlap' : 'open',
    turnaroundPolicy: turnaround.policy,
    turnaroundMinutes: turnaround.minutes
  };
}

type SpaceDelegate = {
  findMany(args: unknown): Promise<SpaceRecord[]>;
  findUnique(args: unknown): Promise<SpaceRecord | null>;
};

type AllocationDelegate = {
  findMany(args: unknown): Promise<AllocationWindow[]>;
};

type DatabaseClient = {
  space: SpaceDelegate;
  allocation: AllocationDelegate;
};

const db = prisma as unknown as DatabaseClient;

export const prismaSpacesRepository: SpacesRepository = {
  async listActiveSpaces() {
    return db.space.findMany({
      where: { isActive: true },
      select: SPACE_SELECT,
      orderBy: { name: 'asc' }
    });
  },
  async findActiveSpaceBySlug(slug) {
    const row = await db.space.findUnique({
      where: { slug },
      select: SPACE_SELECT
    });
    if (!row || !row.isActive) return null;
    return row;
  },
  async listActiveAllocations(spaceId) {
    return db.allocation.findMany({
      where: { spaceId, isActive: true },
      select: { startTime: true, endTime: true }
    });
  }
};
`;

const spacesRoutes = `import { Router } from 'express';
import {
  AvailabilityQuerySchema,
  AvailabilityResponseSchema,
  SpaceListResponseSchema,
  SpaceSchema
} from '@eventhall/shared-types';
import {
  checkAvailability,
  prismaSpacesRepository,
  type SpacesRepository
} from '../services/spaces.service';

function readSlug(value: string | string[] | undefined): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value;
  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim() !== '') return value[0];
  return null;
}

function validationError(message: string) {
  return {
    error: {
      code: 'VALIDATION_ERROR',
      message
    }
  };
}

function notFound(message: string) {
  return {
    error: {
      code: 'NOT_FOUND',
      message
    }
  };
}

export function createSpacesRouter(repository: SpacesRepository = prismaSpacesRepository): Router {
  const router = Router();

  router.get('/', async (_request, response, next) => {
    try {
      const spaces = await repository.listActiveSpaces();
      response.status(200).json(SpaceListResponseSchema.parse({ spaces }));
    } catch (error) {
      next(error);
    }
  });

  router.get('/:slug/availability', async (request, response, next) => {
    try {
      const slug = readSlug(request.params.slug);
      if (!slug) {
        response.status(400).json(validationError('A space slug is required.'));
        return;
      }

      const parsed = AvailabilityQuerySchema.safeParse({
        start: request.query.start,
        end: request.query.end
      });
      if (!parsed.success) {
        response.status(400).json(validationError('start and end must be valid timestamps with a timezone.'));
        return;
      }

      const result = await checkAvailability(
        repository,
        slug,
        new Date(parsed.data.start),
        new Date(parsed.data.end)
      );

      if (result.status === 'not_found') {
        response.status(404).json(notFound('That space was not found.'));
        return;
      }
      if (result.status === 'invalid_range') {
        response.status(400).json(validationError('end must be after start.'));
        return;
      }

      response.status(200).json(AvailabilityResponseSchema.parse({
        available: result.available,
        reason: result.reason,
        turnaroundPolicy: result.turnaroundPolicy,
        turnaroundMinutes: result.turnaroundMinutes
      }));
    } catch (error) {
      next(error);
    }
  });

  router.get('/:slug', async (request, response, next) => {
    try {
      const slug = readSlug(request.params.slug);
      if (!slug) {
        response.status(400).json(validationError('A space slug is required.'));
        return;
      }
      const space = await repository.findActiveSpaceBySlug(slug);
      if (!space) {
        response.status(404).json(notFound('That space was not found.'));
        return;
      }
      response.status(200).json(SpaceSchema.parse(space));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export const spacesRouter = createSpacesRouter();
`;

const spacesTest = `import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createSpacesRouter } from '../src/routes/spaces';
import type { SpacesRepository } from '../src/services/spaces.service';

const space = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Grand Hall',
  slug: 'grand-hall',
  capacitySeated: 120,
  capacityStanding: 180,
  basePriceCents: 250000,
  isActive: true
};

function appFor(repository: SpacesRepository) {
  const app = express();
  app.use('/api/v1/spaces', createSpacesRouter(repository));
  return app;
}

const openRepository: SpacesRepository = {
  async listActiveSpaces() {
    return [space];
  },
  async findActiveSpaceBySlug(slug) {
    return slug === space.slug ? space : null;
  },
  async listActiveAllocations() {
    return [];
  }
};

async function withTurnaround(value: string | undefined, run: () => Promise<void>): Promise<void> {
  const previous = process.env.VENUE_TURNAROUND_MINUTES;
  if (value === undefined) delete process.env.VENUE_TURNAROUND_MINUTES;
  else process.env.VENUE_TURNAROUND_MINUTES = value;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.VENUE_TURNAROUND_MINUTES;
    else process.env.VENUE_TURNAROUND_MINUTES = previous;
  }
}

test('GET /api/v1/spaces returns active spaces', async () => {
  const response = await request(appFor(openRepository)).get('/api/v1/spaces');
  assert.equal(response.status, 200);
  assert.equal(response.body.spaces.length, 1);
  assert.equal(response.body.spaces[0].slug, 'grand-hall');
});

test('GET /api/v1/spaces/:slug returns one active space', async () => {
  const response = await request(appFor(openRepository)).get('/api/v1/spaces/grand-hall');
  assert.equal(response.status, 200);
  assert.equal(response.body.slug, 'grand-hall');
  assert.equal(response.body.name, 'Grand Hall');
});

test('availability is open when nothing overlaps and turnaround is unset', async () => {
  await withTurnaround(undefined, async () => {
    const response = await request(appFor(openRepository)).get(
      '/api/v1/spaces/grand-hall/availability?start=2026-06-01T10:00:00.000Z&end=2026-06-01T14:00:00.000Z'
    );
    assert.equal(response.status, 200);
    assert.equal(response.body.available, true);
    assert.equal(response.body.reason, 'open');
    assert.equal(response.body.turnaroundPolicy, 'unset');
    assert.equal(response.body.turnaroundMinutes, 0);
  });
});

test('overlap response does not include another customer booking', async () => {
  const busy: SpacesRepository = {
    async listActiveSpaces() {
      return [space];
    },
    async findActiveSpaceBySlug(slug) {
      return slug === space.slug ? space : null;
    },
    async listActiveAllocations() {
      return [{
        startTime: new Date('2026-06-01T12:00:00.000Z'),
        endTime: new Date('2026-06-01T16:00:00.000Z')
      }];
    }
  };

  await withTurnaround(undefined, async () => {
    const response = await request(appFor(busy)).get(
      '/api/v1/spaces/grand-hall/availability?start=2026-06-01T15:00:00.000Z&end=2026-06-01T18:00:00.000Z'
    );
    assert.equal(response.status, 200);
    assert.equal(response.body.available, false);
    assert.equal(response.body.reason, 'overlap');
    const serialized = JSON.stringify(response.body);
    assert.equal(serialized.includes('customer'), false);
    assert.equal(serialized.includes('reservation'), false);
    assert.equal(serialized.includes('email'), false);
  });
});

test('configured turnaround blocks the buffer only, and bad lookups fail cleanly', async () => {
  const buffered: SpacesRepository = {
    async listActiveSpaces() {
      return [space];
    },
    async findActiveSpaceBySlug(slug) {
      return slug === space.slug ? space : null;
    },
    async listActiveAllocations() {
      return [{
        startTime: new Date('2026-06-01T10:00:00.000Z'),
        endTime: new Date('2026-06-01T12:00:00.000Z')
      }];
    }
  };

  await withTurnaround('60', async () => {
    const blocked = await request(appFor(buffered)).get(
      '/api/v1/spaces/grand-hall/availability?start=2026-06-01T12:30:00.000Z&end=2026-06-01T14:00:00.000Z'
    );
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.available, false);
    assert.equal(blocked.body.reason, 'overlap');
    assert.equal(blocked.body.turnaroundPolicy, 'configured');
    assert.equal(blocked.body.turnaroundMinutes, 60);

    const openAfterBuffer = await request(appFor(buffered)).get(
      '/api/v1/spaces/grand-hall/availability?start=2026-06-01T13:00:00.000Z&end=2026-06-01T15:00:00.000Z'
    );
    assert.equal(openAfterBuffer.status, 200);
    assert.equal(openAfterBuffer.body.available, true);
    assert.equal(openAfterBuffer.body.reason, 'open');
  });

  const missing = await request(appFor(openRepository)).get(
    '/api/v1/spaces/missing-hall/availability?start=2026-06-01T10:00:00.000Z&end=2026-06-01T12:00:00.000Z'
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');

  const bad = await request(appFor(openRepository)).get(
    '/api/v1/spaces/grand-hall/availability?start=not-a-date&end=also-bad'
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
});
`;

const manifest = new Map([
  ['packages/shared-types/src/spaces.ts', spacesTypes],
  ['apps/api/src/services/spaces.service.ts', spacesService],
  ['apps/api/src/routes/spaces.ts', spacesRoutes],
  ['apps/api/test/spaces-availability.test.ts', spacesTest]
]);

function endingOf(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function resolveTarget(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new Error('Manifest contains an empty path.');
  }
  if (path.win32.isAbsolute(relativePath) || path.posix.isAbsolute(relativePath)) {
    throw new Error('Absolute target path is forbidden: ' + relativePath);
  }
  const normalized = relativePath.replaceAll('\\', '/');
  const parts = normalized.split('/');
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) {
    throw new Error('Traversal or ambiguous manifest path: ' + relativePath);
  }
  const target = path.resolve(root, ...parts);
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Target escapes project root: ' + relativePath);
  }
  return target;
}

function backupName(target) {
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  let candidate = target + '.bak-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = target + '.bak-' + stamp + '-' + String(suffix);
    suffix += 1;
  }
  return candidate;
}

function patchIndex(text) {
  if (text.includes("from './spaces'") || text.includes('from "./spaces"')) return text;
  const ending = endingOf(text);
  let end = text.length;
  while (end > 0) {
    const char = text[end - 1];
    if (char !== ' ' && char !== '\n' && char !== '\r' && char !== '\t') break;
    end -= 1;
  }
  return text.slice(0, end) + ending + "export * from './spaces';" + ending;
}

function patchApp(text) {
  if (text.includes('spacesRouter')) return text;
  const ending = endingOf(text);
  const lines = text.split(/\r?\n/);
  let lastImport = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trimStart().startsWith('import ')) lastImport = i;
  }
  if (lastImport === -1) {
    throw new Error('Could not patch apps/api/src/app.ts: no import statements found.');
  }
  let importEnd = lastImport;
  while (importEnd < lines.length && !lines[importEnd].includes(';')) importEnd += 1;
  if (importEnd >= lines.length) {
    throw new Error('Could not patch apps/api/src/app.ts: an import statement is not terminated.');
  }
  lines.splice(importEnd + 1, 0, "import { spacesRouter } from './routes/spaces';");

  const mount = "app.use('/api/v1/spaces', spacesRouter);";
  const notFoundAt = lines.findIndex((line) => line.includes('app.use') && line.includes('notFoundHandler'));
  if (notFoundAt !== -1) {
    lines.splice(notFoundAt, 0, mount);
  } else {
    const healthAt = lines.findIndex((line) => line.includes('/api/v1/health') && line.includes('healthRouter'));
    if (healthAt === -1) {
      throw new Error('Could not patch apps/api/src/app.ts: no route mount point found. Paste apps/api/src/app.ts.');
    }
    lines.splice(healthAt + 1, 0, mount);
  }
  return lines.join(ending);
}

function patchPackage(text) {
  const pkg = JSON.parse(text);
  if (!pkg.scripts || typeof pkg.scripts.test !== 'string') {
    throw new Error('apps/api/package.json has no test script.');
  }
  if (!pkg.scripts.test.includes('test/spaces-availability.test.ts')) {
    pkg.scripts.test = pkg.scripts.test + ' test/spaces-availability.test.ts';
  }
  return JSON.stringify(pkg, null, 2) + '\n';
}

function selfCheck() {
  const index = patchIndex("export * from './auth';\r\n");
  if (!index.includes("export * from './spaces';")) {
    throw new Error('Self-check failed: index.ts export was not added.');
  }
  if (index.includes('\\n')) {
    throw new Error('Self-check failed: index.ts patch contains a literal backslash-n.');
  }

  const app = patchApp(
    "import { healthRouter } from './routes/health';\n" +
    "export const app = express();\n" +
    "app.use('/api/v1/health', healthRouter);\n" +
    "app.use(notFoundHandler);\n"
  );
  if (!app.includes("import { spacesRouter } from './routes/spaces';")) {
    throw new Error('Self-check failed: spaces import was not added.');
  }
  if (!app.includes("app.use('/api/v1/spaces', spacesRouter);")) {
    throw new Error('Self-check failed: spaces route was not mounted.');
  }
  if (app.indexOf("app.use('/api/v1/spaces', spacesRouter);") > app.indexOf('notFoundHandler')) {
    throw new Error('Self-check failed: spaces route was mounted after the 404 handler.');
  }

  const pkg = patchPackage('{"scripts":{"test":"tsx --test test/health.test.ts"}}');
  const parsed = JSON.parse(pkg);
  if (!parsed.scripts.test.includes('test/spaces-availability.test.ts')) {
    throw new Error('Self-check failed: test script was not updated.');
  }
  if (!spacesService.includes("char >= '0' && char <= '9'")) {
    throw new Error('Self-check failed: turnaround digit check is missing.');
  }
}

function main() {
  selfCheck();

  const created = [...manifest.keys()].map((relativePath) => [relativePath, resolveTarget(relativePath)]);
  const patches = [
    ['packages/shared-types/src/index.ts', resolveTarget('packages/shared-types/src/index.ts'), patchIndex],
    ['apps/api/src/app.ts', resolveTarget('apps/api/src/app.ts'), patchApp],
    ['apps/api/package.json', resolveTarget('apps/api/package.json'), patchPackage]
  ];

  console.log('EventHall Batch 5 targets from ' + root + ':');
  for (const [relativePath, target] of created) {
    console.log('  ' + relativePath + ' — ' + (fs.existsSync(target) ? 'exists' : 'new'));
  }
  for (const [relativePath, target] of patches) {
    console.log('  ' + relativePath + ' — patch ' + (fs.existsSync(target) ? 'existing' : 'MISSING'));
  }

  const missingPatches = patches.filter((entry) => !fs.existsSync(entry[1]));
  if (missingPatches.length > 0) {
    console.error('Required files are missing. No files were written.');
    for (const [relativePath] of missingPatches) console.error('  ' + relativePath);
    process.exitCode = 1;
    return;
  }

  const existingCreated = created.filter((entry) => fs.existsSync(entry[1]));
  if (!force) {
    console.error('This batch patches existing files. Re-run with --force. No files were written.');
    process.exitCode = 1;
    return;
  }

  const patched = patches.map(([relativePath, target, patch]) => {
    return [relativePath, target, patch(fs.readFileSync(target, 'utf8'))];
  });

  const backups = [
    ...existingCreated.map(([relativePath, target]) => [relativePath, target, backupName(target)]),
    ...patches.map(([relativePath, target]) => [relativePath, target, backupName(target)])
  ];

  if (dryRun) {
    console.log('Backups that --force would create:');
    for (const [relativePath, , backup] of backups) {
      console.log('  ' + relativePath + ' -> ' + path.relative(root, backup));
    }
    console.log('[DRY RUN] No files written.');
    return;
  }

  try {
    for (const [relativePath, target, backup] of backups) {
      fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
      console.log('Backup: ' + relativePath + ' -> ' + path.relative(root, backup));
    }
    for (const [relativePath, target] of created) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const content = manifest.get(relativePath);
      if (typeof content !== 'string') throw new Error('Missing content for ' + relativePath);
      fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'w' });
      console.log('Wrote: ' + relativePath);
    }
    for (const [relativePath, target, content] of patched) {
      fs.writeFileSync(target, content, { encoding: 'utf8' });
      console.log('Patched: ' + relativePath);
    }
    console.log('Batch 5 files written.');
  } catch (error) {
    console.error('Write failed. Existing files were not deleted; backups are retained where created.');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}