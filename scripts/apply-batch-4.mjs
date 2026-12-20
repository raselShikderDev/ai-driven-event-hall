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
  ['packages/shared-types/src/auth.ts', `import { z } from 'zod';

export const UserRoleSchema = z.enum([
  'SUPER_ADMIN',
  'ADMIN',
  'VENUE_MANAGER',
  'COORDINATOR',
  'FINANCE',
  'OPERATIONS',
  'CONTENT_EDITOR',
  'CUSTOMER'
]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const StaffRoleSchema = z.enum([
  'ADMIN',
  'VENUE_MANAGER',
  'COORDINATOR',
  'FINANCE',
  'OPERATIONS',
  'CONTENT_EDITOR'
]);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
}).strict();
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const AuthenticatedUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string().min(1),
  role: UserRoleSchema
}).strict();
export type AuthenticatedUser = z.infer<typeof AuthenticatedUserSchema>;

export const AuthTokenPayloadSchema = z.object({
  sub: z.string().uuid(),
  email: z.string().email(),
  role: UserRoleSchema,
  fullName: z.string().min(1)
}).strict();
export type AuthTokenPayload = z.infer<typeof AuthTokenPayloadSchema>;

export const LoginResponseSchema = z.object({
  user: AuthenticatedUserSchema
}).strict();
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

export const ProvisionStaffRequestSchema = z.object({
  email: z.string().email(),
  fullName: z.string().trim().min(2),
  role: StaffRoleSchema,
  temporaryPassword: z.string().min(12),
  phoneNumber: z.string().trim().min(7).max(20).optional()
}).strict();
export type ProvisionStaffRequest = z.infer<typeof ProvisionStaffRequestSchema>;

export const StaffSummarySchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string().min(1),
  role: StaffRoleSchema,
  phoneNumber: z.string().nullable().optional(),
  createdAt: z.string().datetime()
}).strict();
export type StaffSummary = z.infer<typeof StaffSummarySchema>;

export const ProvisionStaffResponseSchema = z.object({
  message: z.string().min(1),
  staff: StaffSummarySchema
}).strict();
export type ProvisionStaffResponse = z.infer<typeof ProvisionStaffResponseSchema>;

export const StaffListResponseSchema = z.object({
  staff: z.array(StaffSummarySchema)
}).strict();
export type StaffListResponse = z.infer<typeof StaffListResponseSchema>;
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

export * from './auth';
`],

  ['apps/api/package.json', `{
  "name": "@eventhall/api",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "npm run build --workspace=@eventhall/shared-types && tsx watch src/server.ts",
    "build": "npm run build --workspace=@eventhall/shared-types && tsc -p tsconfig.json",
    "typecheck": "npm run build --workspace=@eventhall/shared-types && tsc --noEmit -p tsconfig.json",
    "test": "npm run build --workspace=@eventhall/shared-types && tsx --test test/health.test.ts test/auth-rbac.test.ts",
    "start": "node dist/src/server.js"
  },
  "dependencies": {
    "@eventhall/database": "*",
    "@eventhall/shared-types": "*",
    "@prisma/client": "^6.19.3",
    "bcrypt": "^5.1.1",
    "cookie-parser": "^1.4.7",
    "dotenv": "^16.4.7",
    "express": "^5.1.0",
    "jsonwebtoken": "^9.0.2",
    "zod": "^3.25.0"
  },
  "devDependencies": {
    "@types/bcrypt": "^5.0.2",
    "@types/cookie-parser": "^1.4.8",
    "@types/express": "^5.0.1",
    "@types/jsonwebtoken": "^9.0.9",
    "@types/node": "^22.13.10",
    "@types/supertest": "^6.0.2",
    "supertest": "^7.1.0",
    "tsx": "^4.19.3",
    "typescript": "^5.8.0"
  }
}
`],

  ['apps/api/src/config.ts', `import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const ApiConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  JWT_SECRET: z.string().min(16).default('local-dev-jwt-secret-min-16-characters-required'),
  JWT_EXPIRES_IN: z.string().default('8h'),
  COOKIE_SECRET: z.string().min(16).default('local-dev-cookie-secret-min-16-chars-req'),
  COOKIE_NAME: z.string().default('eh_auth_token')
});

const parsed = ApiConfigSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error('Invalid API configuration: ' + parsed.error.message);
}

export const apiConfig = {
  environment: parsed.data.NODE_ENV,
  host: parsed.data.API_HOST,
  port: parsed.data.API_PORT,
  jwtSecret: parsed.data.JWT_SECRET,
  jwtExpiresIn: parsed.data.JWT_EXPIRES_IN,
  cookieSecret: parsed.data.COOKIE_SECRET,
  cookieName: parsed.data.COOKIE_NAME,
  isProduction: parsed.data.NODE_ENV === 'production'
} as const;
`],

  ['apps/api/src/services/token.ts', `import jwt from 'jsonwebtoken';
import { AuthTokenPayload, AuthTokenPayloadSchema } from '@eventhall/shared-types';
import { apiConfig } from '../config';

export function signToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, apiConfig.jwtSecret, {
    expiresIn: apiConfig.jwtExpiresIn as jwt.SignOptions['expiresIn']
  });
}

export function verifyToken(rawToken: string): AuthTokenPayload {
  const decoded = jwt.verify(rawToken, apiConfig.jwtSecret);
  return AuthTokenPayloadSchema.parse(decoded);
}
`],

  ['apps/api/src/middleware/auth.ts', `import type { Request, Response, NextFunction } from 'express';
import { UserRole, AuthTokenPayload } from '@eventhall/shared-types';
import { apiConfig } from '../config';
import { verifyToken } from '../services/token';

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
    }
  }
}

export function extractAuthToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  if (req.cookies && req.cookies[apiConfig.cookieName]) {
    return req.cookies[apiConfig.cookieName];
  }
  return null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractAuthToken(req);
  if (!token) {
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication is required to access this resource.'
      }
    });
    return;
  }

  try {
    const payload = verifyToken(token);
    req.user = payload;
    next();
  } catch (_err) {
    res.status(401).json({
      error: {
        code: 'INVALID_TOKEN',
        message: 'The authentication token is invalid or has expired.'
      }
    });
  }
}

export function requireRole(allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication is required.'
        }
      });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Insufficient privileges for this operation.'
        }
      });
      return;
    }

    next();
  };
}

export const requireSuperAdmin = requireRole(['SUPER_ADMIN']);
`],

  ['apps/api/src/controllers/auth.controller.ts', `import type { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcrypt';
import { prisma } from '@eventhall/database';
import { LoginRequestSchema, LoginResponseSchema } from '@eventhall/shared-types';
import { apiConfig } from '../config';
import { signToken } from '../services/token';

export async function loginHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = LoginRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')
        }
      });
      return;
    }

    const { email, password } = parsed.data;

    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase() }
    });

    if (!user || !user.passwordHash) {
      res.status(401).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password.'
        }
      });
      return;
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      res.status(401).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password.'
        }
      });
      return;
    }

    const tokenPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName
    };

    const token = signToken(tokenPayload);

    res.cookie(apiConfig.cookieName, token, {
      httpOnly: true,
      secure: apiConfig.isProduction,
      sameSite: 'lax',
      path: '/'
    });

    const responseBody = LoginResponseSchema.parse({
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role
      }
    });

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
}

export async function meHandler(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Authentication is required.' }
    });
    return;
  }

  res.status(200).json({
    user: {
      id: req.user.sub,
      email: req.user.email,
      fullName: req.user.fullName,
      role: req.user.role
    }
  });
}

export async function logoutHandler(_req: Request, res: Response): Promise<void> {
  res.clearCookie(apiConfig.cookieName, {
    httpOnly: true,
    path: '/'
  });
  res.status(200).json({ message: 'Logged out successfully.' });
}
`],

  ['apps/api/src/controllers/owner-staff.controller.ts', `import type { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcrypt';
import { prisma } from '@eventhall/database';
import {
  ProvisionStaffRequestSchema,
  ProvisionStaffResponseSchema,
  StaffListResponseSchema
} from '@eventhall/shared-types';

export async function provisionStaffHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = ProvisionStaffRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')
        }
      });
      return;
    }

    const { email, fullName, role, temporaryPassword, phoneNumber } = parsed.data;

    const existing = await prisma.user.findUnique({
      where: { email: email.toLowerCase() }
    });

    if (existing) {
      res.status(409).json({
        error: {
          code: 'CONFLICT',
          message: 'A user with this email address already exists.'
        }
      });
      return;
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(temporaryPassword, salt);

    const createdStaff = await prisma.$transaction(async (tx) => {
      const staff = await tx.user.create({
        data: {
          email: email.toLowerCase(),
          fullName,
          role,
          passwordHash,
          phoneNumber: phoneNumber || null,
          createdByUserId: req.user!.sub
        }
      });

      await tx.auditLog.create({
        data: {
          userId: req.user!.sub,
          action: 'STAFF_PROVISIONED',
          entityType: 'User',
          entityId: staff.id,
          newData: {
            email: staff.email,
            role: staff.role,
            fullName: staff.fullName
          },
          reason: 'Initial staff provisioning by Super Admin',
          ipAddress: req.ip || null
        }
      });

      return staff;
    });

    const body = ProvisionStaffResponseSchema.parse({
      message: 'Staff account provisioned successfully.',
      staff: {
        id: createdStaff.id,
        email: createdStaff.email,
        fullName: createdStaff.fullName,
        role: createdStaff.role as any,
        phoneNumber: createdStaff.phoneNumber,
        createdAt: createdStaff.createdAt.toISOString()
      }
    });

    res.status(201).json(body);
  } catch (error) {
    next(error);
  }
}

export async function listStaffHandler(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const staffMembers = await prisma.user.findMany({
      where: {
        role: {
          notIn: ['CUSTOMER', 'SUPER_ADMIN']
        }
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        phoneNumber: true,
        createdAt: true
      }
    });

    const body = StaffListResponseSchema.parse({
      staff: staffMembers.map((m) => ({
        id: m.id,
        email: m.email,
        fullName: m.fullName,
        role: m.role as any,
        phoneNumber: m.phoneNumber,
        createdAt: m.createdAt.toISOString()
      }))
    });

    res.status(200).json(body);
  } catch (error) {
    next(error);
  }
}
`],

  ['apps/api/src/routes/auth.ts', `import { Router } from 'express';
import { loginHandler, meHandler, logoutHandler } from '../controllers/auth.controller';
import { requireAuth } from '../middleware/auth';

export const authRouter = Router();

authRouter.post('/login', loginHandler);
authRouter.get('/me', requireAuth, meHandler);
authRouter.post('/logout', requireAuth, logoutHandler);
`],

  ['apps/api/src/routes/owner.ts', `import { Router } from 'express';
import { requireAuth, requireSuperAdmin } from '../middleware/auth';
import { provisionStaffHandler, listStaffHandler } from '../controllers/owner-staff.controller';

export const ownerRouter = Router();

// Strictly enforce Super Admin only for all owner endpoints
ownerRouter.use(requireAuth);
ownerRouter.use(requireSuperAdmin);

ownerRouter.post('/staff', provisionStaffHandler);
ownerRouter.get('/staff', listStaffHandler);
`],

  ['apps/api/src/app.ts', `import express from 'express';
import cookieParser from 'cookie-parser';
import { errorHandler, notFoundHandler } from './middleware/errors';
import { healthRouter } from './routes/health';
import { authRouter } from './routes/auth';
import { ownerRouter } from './routes/owner';
import { apiConfig } from './config';

export const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser(apiConfig.cookieSecret));

app.use('/api/v1/health', healthRouter);
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/owner', ownerRouter);

app.use(notFoundHandler);
app.use(errorHandler);
`],

  ['apps/api/test/auth-rbac.test.ts', `import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { app } from '../src/app';
import { signToken } from '../src/services/token';

const mockSuperAdminToken = signToken({
  sub: 'a0000000-0000-0000-0000-000000000001',
  email: 'owner@eventhall.local',
  role: 'SUPER_ADMIN',
  fullName: 'Venue Owner'
});

const mockManagerToken = signToken({
  sub: 'b0000000-0000-0000-0000-000000000002',
  email: 'manager@eventhall.local',
  role: 'VENUE_MANAGER',
  fullName: 'Venue Manager'
});

const mockCustomerToken = signToken({
  sub: 'c0000000-0000-0000-0000-000000000003',
  email: 'customer@example.com',
  role: 'CUSTOMER',
  fullName: 'Regular Customer'
});

test('POST /api/v1/owner/staff rejects unauthenticated requests with 401', async () => {
  const res = await request(app)
    .post('/api/v1/owner/staff')
    .send({
      email: 'test@eventhall.local',
      fullName: 'Test Staff',
      role: 'COORDINATOR',
      temporaryPassword: 'TempPassword123!'
    });

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('POST /api/v1/owner/staff strictly returns 403 Forbidden for VENUE_MANAGER', async () => {
  const res = await request(app)
    .post('/api/v1/owner/staff')
    .set('Authorization', 'Bearer ' + mockManagerToken)
    .send({
      email: 'test@eventhall.local',
      fullName: 'Test Staff',
      role: 'COORDINATOR',
      temporaryPassword: 'TempPassword123!'
    });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('POST /api/v1/owner/staff strictly returns 403 Forbidden for CUSTOMER', async () => {
  const res = await request(app)
    .post('/api/v1/owner/staff')
    .set('Authorization', 'Bearer ' + mockCustomerToken)
    .send({
      email: 'test@eventhall.local',
      fullName: 'Test Staff',
      role: 'COORDINATOR',
      temporaryPassword: 'TempPassword123!'
    });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('POST /api/v1/owner/staff rejects attempt to create SUPER_ADMIN role with 400', async () => {
  const res = await request(app)
    .post('/api/v1/owner/staff')
    .set('Authorization', 'Bearer ' + mockSuperAdminToken)
    .send({
      email: 'another_owner@eventhall.local',
      fullName: 'Fake Owner',
      role: 'SUPER_ADMIN',
      temporaryPassword: 'TempPassword123!'
    });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('GET /api/v1/auth/me returns 401 when no token is present', async () => {
  const res = await request(app).get('/api/v1/auth/me');
  assert.equal(res.status, 401);
});

test('GET /api/v1/auth/me returns user profile when Bearer token is provided', async () => {
  const res = await request(app)
    .get('/api/v1/auth/me')
    .set('Authorization', 'Bearer ' + mockSuperAdminToken);

  assert.equal(res.status, 200);
  assert.equal(res.body.user.role, 'SUPER_ADMIN');
  assert.equal(res.body.user.email, 'owner@eventhall.local');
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

  console.log('EventHall Batch 4 targets (' + targets.length + ') from ' + root + ':');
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
    console.log('Batch 4 files written successfully.');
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