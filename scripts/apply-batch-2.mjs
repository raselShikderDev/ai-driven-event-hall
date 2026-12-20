#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknown = args.filter((arg) => !['--dry-run', '--force'].includes(arg));
if (unknown.length) {
  console.error(`Unknown argument(s): ${unknown.join(', ')}`);
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
const manifest = new Map([
  ['.env.example', `# EventHall local development environment template
# Copy to .env and set a unique local password. Keep both passwords identical.
POSTGRES_USER=eventhall_admin
POSTGRES_PASSWORD=replace-with-a-unique-local-url-safe-password
POSTGRES_DB=eventhall_dev
POSTGRES_PORT=5433
DATABASE_URL=postgresql://eventhall_admin:replace-with-a-unique-local-url-safe-password@localhost:5433/eventhall_dev?schema=public
REDIS_PORT=6380
REDIS_URL=redis://localhost:6380
SUPER_ADMIN_EMAIL=
SUPER_ADMIN_PASSWORD=
SUPER_ADMIN_FULL_NAME=Venue Owner

# Venue policies remain unset until approved.
# VENUE_HOLD_EXPIRY_HOURS=
# VENUE_DEPOSIT_RATIO=
# VENUE_TURNAROUND_MINUTES=
# VENUE_TAX_RATE=
`],
  ['docker-compose.yml', `services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: \${POSTGRES_USER:-eventhall_admin}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in the project .env file}
      POSTGRES_DB: \${POSTGRES_DB:-eventhall_dev}
    ports:
      - "\${POSTGRES_PORT:-5433}:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \${POSTGRES_USER:-eventhall_admin} -d \${POSTGRES_DB:-eventhall_dev}"]
      interval: 5s
      timeout: 5s
      retries: 10
      start_period: 5s
    restart: unless-stopped

  redis:
    image: redis:7-alpine
    ports:
      - "\${REDIS_PORT:-6380}:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 5s
      retries: 10
    restart: unless-stopped

volumes:
  postgres_data:
    driver: local
  redis_data:
    driver: local
`],
  ['packages/database/src/config.ts', `export interface VenueOperationalConfig {
  holdExpiryHours?: number;
  depositRatio?: number;
  turnaroundMinutes?: number;
  taxRate?: number;
}

function optionalNumber(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(\`\${name} must be a finite number.\`);
  return value;
}

export function getVenueConfig(): VenueOperationalConfig {
  const holdExpiryHours = optionalNumber('VENUE_HOLD_EXPIRY_HOURS');
  const depositRatio = optionalNumber('VENUE_DEPOSIT_RATIO');
  const turnaroundMinutes = optionalNumber('VENUE_TURNAROUND_MINUTES');
  const taxRate = optionalNumber('VENUE_TAX_RATE');
  if (holdExpiryHours !== undefined && holdExpiryHours <= 0) throw new Error('VENUE_HOLD_EXPIRY_HOURS must be greater than zero.');
  if (depositRatio !== undefined && (depositRatio < 0 || depositRatio > 1)) throw new Error('VENUE_DEPOSIT_RATIO must be between 0 and 1.');
  if (turnaroundMinutes !== undefined && turnaroundMinutes < 0) throw new Error('VENUE_TURNAROUND_MINUTES cannot be negative.');
  if (taxRate !== undefined && taxRate < 0) throw new Error('VENUE_TAX_RATE cannot be negative.');
  return { holdExpiryHours, depositRatio, turnaroundMinutes, taxRate };
}
`],
  ['packages/database/prisma.config.ts', `import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, env } from 'prisma/config';

// Load simple KEY=value entries from the repository-root .env without adding dependencies.
const envPath = path.resolve(__dirname, '../../.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\\r?\\n/)) {
    const match = line.match(/^\\s*(?:export\\s+)?([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*(.*)\\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: env('DATABASE_URL') }
});
`],
  ['packages/database/prisma/migrations/migration_lock.toml', `provider = "postgresql"\n`]
]);

function isInsideRoot(target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function resolveTarget(relative) {
  if (!relative || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) throw new Error(`Invalid or absolute path: ${relative}`);
  if (relative.split(/[\\/]+/).some((part) => !part || part === '..')) throw new Error(`Unsafe path: ${relative}`);
  const target = path.resolve(root, relative);
  if (!isInsideRoot(target)) throw new Error(`Path escapes project root: ${relative}`);
  let parent = path.dirname(target);
  while (!fs.existsSync(parent)) {
    const next = path.dirname(parent);
    if (next === parent) throw new Error(`Cannot resolve parent for ${relative}`);
    parent = next;
  }
  if (!isInsideRoot(fs.realpathSync(parent))) throw new Error(`Parent symlink escapes project root: ${relative}`);
  return target;
}
function backupPath(target) {
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  let candidate = `${target}.bak-${stamp}`;
  let suffix = 1;
  while (fs.existsSync(candidate)) candidate = `${target}.bak-${stamp}-${suffix++}`;
  return candidate;
}

try {
  const targets = [...manifest].map(([relative]) => [relative, resolveTarget(relative)]);
  console.log(`Batch 2 targets (${targets.length}) from ${root}:`);
  for (const [relative, target] of targets) console.log(`  ${relative} — ${fs.existsSync(target) ? 'exists' : 'new'}`);

  const invalid = targets.filter(([, target]) => fs.existsSync(target) && (!fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink()));
  if (invalid.length) throw new Error(`Refusing non-regular targets: ${invalid.map(([name]) => name).join(', ')}`);
  const existing = targets.filter(([, target]) => fs.existsSync(target));
  if (existing.length && !force) {
    console.error('No files written: targets already exist. Review them, then use --force to back them up and replace.');
    process.exitCode = 1;
  } else if (dryRun) {
    console.log('[DRY RUN] No files written.');
  } else {
    const backups = existing.map(([name, target]) => [name, target, backupPath(target)]);
    for (const [name, target, backup] of backups) {
      fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
      console.log(`Backup: ${name} -> ${path.relative(root, backup)}`);
    }
    for (const [relative, target] of targets) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, manifest.get(relative), { encoding: 'utf8', flag: force ? 'w' : 'wx' });
      console.log(`Wrote: ${relative}`);
    }
    console.log('Batch 2 files written.');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}