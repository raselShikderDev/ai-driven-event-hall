#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const allowedArgs = new Set(['--dry-run', '--force']);
const args = process.argv.slice(2);
const unknownArgs = args.filter((arg) => !allowedArgs.has(arg));
if (unknownArgs.length > 0) {
  console.error(`Unknown argument(s): ${unknownArgs.join(', ')}`);
  process.exit(2);
}

const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const root = fs.realpathSync(process.cwd());
const relativePath = 'apps/api/src/services/token.ts';

const content = [
  "import jwt from 'jsonwebtoken';",
  "import { AuthTokenPayload, AuthTokenPayloadSchema } from '@eventhall/shared-types';",
  "import { apiConfig } from '../config';",
  '',
  'export function signToken(payload: AuthTokenPayload): string {',
  '  return jwt.sign(payload, apiConfig.jwtSecret, {',
  "    expiresIn: apiConfig.jwtExpiresIn as jwt.SignOptions['expiresIn']",
  '  });',
  '}',
  '',
  'export function verifyToken(rawToken: string): AuthTokenPayload {',
  '  const decoded = jwt.verify(rawToken, apiConfig.jwtSecret);',
  "  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {",
  "    throw new Error('JWT payload must be an object.');",
  '  }',
  '',
  '  // Validate only EventHall application claims. jsonwebtoken adds registered',
  '  // claims such as iat and exp; strict shared Zod schemas should not reject them.',
  '  const applicationClaims = {',
  '    sub: decoded.sub,',
  '    email: decoded.email,',
  '    role: decoded.role,',
  '    fullName: decoded.fullName',
  '  };',
  '',
  '  return AuthTokenPayloadSchema.parse(applicationClaims);',
  '}',
  ''
].join('\n');

function isInsideRoot(target) {
  const relative = path.relative(root, target);
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function resolveTarget(rel) {
  if (path.isAbsolute(rel) || path.win32.isAbsolute(rel)) {
    throw new Error('Absolute target paths are forbidden.');
  }
  const parts = rel.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`Unsafe target path: ${rel}`);
  }
  const target = path.resolve(root, rel);
  if (!isInsideRoot(target)) throw new Error('Target escapes the project root.');

  let ancestor = path.dirname(target);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('Could not resolve target parent.');
    ancestor = parent;
  }
  if (!isInsideRoot(fs.realpathSync(ancestor))) {
    throw new Error('A parent symlink escapes the project root.');
  }
  return target;
}

function makeBackupPath(target) {
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  let candidate = `${target}.bak-${stamp}`;
  let suffix = 1;
  while (fs.existsSync(candidate)) candidate = `${target}.bak-${stamp}-${suffix++}`;
  return candidate;
}

try {
  const target = resolveTarget(relativePath);
  const exists = fs.existsSync(target);
  console.log(`Project root: ${root}`);
  console.log(`Target: ${relativePath} (${exists ? 'exists' : 'missing'})`);

  if (exists) {
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('Refusing to replace a non-regular file or symbolic link.');
    }
    if (!force) {
      throw new Error('Target already exists. Rerun with --force to create a timestamped backup before replacing it.');
    }
  }

  if (dryRun) {
    if (exists && force) console.log(`Backup planned: ${path.relative(root, makeBackupPath(target))}`);
    console.log('[DRY RUN] No files written.');
  } else {
    if (exists) {
      const backup = makeBackupPath(target);
      fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
      console.log(`Backup created: ${path.relative(root, backup)}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { encoding: 'utf8', flag: force ? 'w' : 'wx' });
    console.log(`Updated: ${relativePath}`);
    console.log('JWT verification fix applied.');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}