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

// Generated files deliberately avoid nested template literals, so their
// interpolation syntax cannot be accidentally evaluated by this writer.
const manifest = new Map([
  ['packages/shared-types/package.json', `{
  "name": "@eventhall/shared-types",
  "version": "0.1.0",
  "private": true,
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "require": "./dist/index.js",
      "default": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json"
  },
  "dependencies": {
    "zod": "^3.25.0"
  },
  "devDependencies": {
    "typescript": "^5.8.0"
  }
}
`],
  ['packages/shared-types/tsconfig.json', `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "moduleResolution": "Node",
    "strict": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "rootDir": "src",
    "outDir": "dist",
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src/**/*.ts"]
}
`],
  ['packages/shared-types/src/index.ts', `import { z } from 'zod';

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('eventhall-api')
}).strict();

export const ApiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1)
  }).strict()
}).strict();

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
`],
  ['apps/api/package.json', `{
  "name": "@eventhall/api",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "npm run build --workspace=@eventhall/shared-types && tsx watch src/server.ts",
    "build": "npm run build --workspace=@eventhall/shared-types && tsc -p tsconfig.json",
    "typecheck": "npm run build --workspace=@eventhall/shared-types && tsc --noEmit -p tsconfig.json",
    "test": "npm run build --workspace=@eventhall/shared-types && tsx --test test/health.test.ts",
    "start": "node dist/src/server.js"
  },
  "dependencies": {
    "@eventhall/shared-types": "*",
    "dotenv": "^16.4.7",
    "express": "^5.1.0",
    "zod": "^3.25.0"
  },
  "devDependencies": {
    "@types/express": "^5.0.1",
    "@types/node": "^22.13.10",
    "@types/supertest": "^6.0.2",
    "supertest": "^7.1.0",
    "tsx": "^4.19.3",
    "typescript": "^5.8.0"
  }
}
`],
  ['apps/api/tsconfig.json', `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "moduleResolution": "Node",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "rootDir": ".",
    "outDir": "dist",
    "sourceMap": true,
    "noUncheckedIndexedAccess": true
  },
  "include": ["src/**/*.ts", "test/**/*.ts"]
}
`],
  ['apps/api/src/config.ts', `import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

// This file is apps/api/src/config.ts in source and dist/src/config.js after build.
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const ApiConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000)
});

const parsed = ApiConfigSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error('Invalid API environment configuration: ' + parsed.error.message);
}

export const apiConfig = {
  environment: parsed.data.NODE_ENV,
  host: parsed.data.API_HOST,
  port: parsed.data.API_PORT
} as const;
`],
  ['apps/api/src/routes/health.ts', `import { Router } from 'express';
import { HealthResponseSchema } from '@eventhall/shared-types';

export const healthRouter = Router();

healthRouter.get('/', (_request, response) => {
  const body = HealthResponseSchema.parse({
    status: 'ok',
    service: 'eventhall-api'
  });
  response.status(200).json(body);
});
`],
  ['apps/api/src/middleware/errors.ts', `import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ApiErrorResponseSchema } from '@eventhall/shared-types';

export const notFoundHandler: RequestHandler = (_request, response) => {
  response.status(404).json(ApiErrorResponseSchema.parse({
    error: {
      code: 'NOT_FOUND',
      message: 'The requested API route was not found.'
    }
  }));
};

export const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
  const candidate = error as { status?: unknown; statusCode?: unknown } | null;
  const rawStatus = candidate?.statusCode ?? candidate?.status;
  const status = typeof rawStatus === 'number' && Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599
    ? rawStatus
    : 500;
  const body = ApiErrorResponseSchema.parse({
    error: {
      code: status === 500 ? 'INTERNAL_SERVER_ERROR' : 'INVALID_REQUEST',
      message: status === 500 ? 'An unexpected server error occurred.' : 'The request could not be processed.'
    }
  });
  response.status(status).json(body);
};
`],
  ['apps/api/src/app.ts', `import express from 'express';
import { errorHandler, notFoundHandler } from './middleware/errors';
import { healthRouter } from './routes/health';

export const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use('/api/v1/health', healthRouter);
app.use(notFoundHandler);
app.use(errorHandler);
`],
  ['apps/api/src/server.ts', `import { app } from './app';
import { apiConfig } from './config';

const server = app.listen(apiConfig.port, apiConfig.host, () => {
  console.log('EventHall API listening on http://' + apiConfig.host + ':' + apiConfig.port);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('Received ' + signal + '; closing API server.');
  server.close((error?: Error) => {
    if (error) {
      console.error('API server shutdown failed.', error);
      process.exitCode = 1;
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
`],
  ['apps/api/test/health.test.ts', `import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { HealthResponseSchema } from '@eventhall/shared-types';
import { app } from '../src/app';

test('GET /api/v1/health returns the shared health contract', async () => {
  const response = await request(app).get('/api/v1/health');

  assert.equal(response.status, 200);
  assert.deepEqual(HealthResponseSchema.parse(response.body), {
    status: 'ok',
    service: 'eventhall-api'
  });
});

test('unknown API routes return the shared error contract', async () => {
  const response = await request(app).get('/api/v1/not-a-route');

  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, 'NOT_FOUND');
  assert.equal(typeof response.body.error.message, 'string');
});
`]
]);

function isInsideRoot(target) {
  const relative = path.relative(root, target);
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

function resolveTarget(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new Error('Manifest contains an empty or invalid path.');
  }
  if (path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw new Error('Absolute manifest path is forbidden: ' + relativePath);
  }
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error('Traversal or ambiguous manifest path is forbidden: ' + relativePath);
  }

  const target = path.resolve(root, relativePath);
  if (!isInsideRoot(target)) throw new Error('Target escapes project root: ' + relativePath);

  let ancestor = path.dirname(target);
  while (!fs.existsSync(ancestor)) {
    const next = path.dirname(ancestor);
    if (next === ancestor) throw new Error('Cannot resolve parent directory for: ' + relativePath);
    ancestor = next;
  }
  if (!isInsideRoot(fs.realpathSync(ancestor))) {
    throw new Error('A parent symlink escapes the project root: ' + relativePath);
  }
  return target;
}

function validateWorkspaceRoot() {
  const rootPackagePath = path.join(root, 'package.json');
  if (!fs.existsSync(rootPackagePath)) {
    throw new Error('Run this script from the project root; package.json was not found.');
  }

  let rootPackage;
  try {
    rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf8'));
  } catch (error) {
    throw new Error('Root package.json is not valid JSON: ' + (error instanceof Error ? error.message : String(error)));
  }

  const patterns = Array.isArray(rootPackage.workspaces)
    ? rootPackage.workspaces
    : rootPackage.workspaces?.packages;
  if (!Array.isArray(patterns)) {
    throw new Error('Root package.json must define npm workspaces including apps/* and packages/*.');
  }
  const hasApps = patterns.includes('apps/*') || patterns.includes('apps/api');
  const hasPackages = patterns.includes('packages/*') || patterns.includes('packages/shared-types');
  if (!hasApps || !hasPackages) {
    throw new Error('Root workspaces must include apps/* and packages/* (or the exact Batch 3 paths). No files were written.');
  }
}

function makeBackupPath(target) {
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  let candidate = target + '.bak-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = target + '.bak-' + stamp + '-' + suffix;
    suffix += 1;
  }
  return candidate;
}

function main() {
  validateWorkspaceRoot();

  const entries = [...manifest.entries()];
  for (const [relativePath, content] of entries) {
    if (typeof content !== 'string') throw new Error('Missing string content for ' + relativePath);
  }
  const targets = entries.map(([relativePath]) => [relativePath, resolveTarget(relativePath)]);

  console.log('EventHall Batch 3 targets (' + targets.length + ') from ' + root + ':');
  for (const [relativePath, target] of targets) {
    console.log('  ' + relativePath + ' — ' + (fs.existsSync(target) ? 'exists' : 'new'));
  }

  const invalid = [];
  const existing = [];
  for (const [relativePath, target] of targets) {
    if (!fs.existsSync(target)) continue;
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) invalid.push(relativePath);
    else existing.push([relativePath, target]);
  }

  if (invalid.length > 0) {
    console.error('Refusing to replace non-regular files or symbolic links:');
    for (const relativePath of invalid) console.error('  ' + relativePath);
    process.exitCode = 1;
    return;
  }

  if (existing.length > 0 && !force) {
    console.error('Existing targets found; stopped without writing. Use --force to back them up before replacement:');
    for (const [relativePath] of existing) console.error('  ' + relativePath);
    process.exitCode = 1;
    return;
  }

  const backups = existing.map(([relativePath, target]) => [relativePath, target, makeBackupPath(target)]);
  if (dryRun) {
    if (force && backups.length > 0) {
      console.log('Backups that --force would create:');
      for (const [relativePath, , backup] of backups) {
        console.log('  ' + relativePath + ' -> ' + path.relative(root, backup));
      }
    }
    console.log('[DRY RUN] No files written.');
    return;
  }

  try {
    // Complete every backup before replacing any existing file.
    for (const [relativePath, target, backup] of backups) {
      fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
      console.log('Backup: ' + relativePath + ' -> ' + path.relative(root, backup));
    }

    for (const [relativePath, target] of targets) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const content = manifest.get(relativePath);
      if (typeof content !== 'string') throw new Error('Missing manifest content for ' + relativePath);
      fs.writeFileSync(target, content, {
        encoding: 'utf8',
        flag: force ? 'w' : 'wx'
      });
      console.log('Wrote: ' + relativePath);
    }
    console.log('Batch 3 files written.');
  } catch (error) {
    console.error('Write failed. No files were deleted; any backups already created were retained.');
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