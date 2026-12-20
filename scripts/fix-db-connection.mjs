#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const root = fs.realpathSync(process.cwd());
const envPath = path.join(root, '.env');
const configPath = path.join(root, 'packages', 'database', 'prisma.config.ts');

if (!fs.existsSync(envPath) || !fs.existsSync(path.join(root, 'docker-compose.yml'))) {
  console.error('Run this from the EventHall project root.');
  process.exit(1);
}

function backup(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const copy = target + '.bak-' + stamp;
  fs.copyFileSync(target, copy, fs.constants.COPYFILE_EXCL);
  console.log('Backup: ' + path.relative(root, copy));
}

function parseEnv(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) values.set(match[1], match[2].replace(/^["']|["']$/g, ''));
  }
  return values;
}

function urlPassword(rawUrl) {
  const at = rawUrl.lastIndexOf('@');
  const scheme = rawUrl.indexOf('://');
  if (scheme < 0 || at < 0) return null;
  const userinfo = rawUrl.slice(scheme + 3, at);
  const colon = userinfo.indexOf(':');
  if (colon < 0) return null;
  return decodeURIComponent(userinfo.slice(colon + 1));
}

function urlTarget(rawUrl) {
  const at = rawUrl.lastIndexOf('@');
  if (at < 0) return null;
  const hostAndPath = rawUrl.slice(at + 1);
  const slash = hostAndPath.indexOf('/');
  const hostPort = slash < 0 ? hostAndPath : hostAndPath.slice(0, slash);
  const db = slash < 0 ? '' : hostAndPath.slice(slash + 1).split('?')[0];
  const userinfo = rawUrl.slice(rawUrl.indexOf('://') + 3, at);
  const user = userinfo.split(':')[0];
  return user + '@' + hostPort + '/' + db;
}

const original = fs.readFileSync(envPath, 'utf8');
const values = parseEnv(original);
const databaseUrl = values.get('DATABASE_URL') || '';
const postgresPassword = values.get('POSTGRES_PASSWORD') || '';
if (!databaseUrl || !postgresPassword) {
  console.error('DATABASE_URL or POSTGRES_PASSWORD is missing from .env. No files were written.');
  process.exit(1);
}
if (urlPassword(databaseUrl) !== postgresPassword) {
  console.error('POSTGRES_PASSWORD and the password inside DATABASE_URL do not match. Fix .env first. No files were written, and the passwords were not printed.');
  process.exit(1);
}

let next = original;
next = next.replace(/^POSTGRES_PORT=5432\s*$/m, 'POSTGRES_PORT=5433');
next = next.replace(/^REDIS_PORT=6379\s*$/m, 'REDIS_PORT=6380');
next = next.replace(/@(localhost|127\.0\.0\.1):5432(?=\/|\?)/g, '@$1:5433');
next = next.replace(/@(localhost|127\.0\.0\.1):6379(?=$|\/|\?)/gm, '@$1:6380');

const config = `import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, env } from 'prisma/config';

function projectEnvPath(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'docker-compose.yml')) && fs.existsSync(path.join(dir, '.env'))) {
      return path.join(dir, '.env');
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Could not find .env next to docker-compose.yml.');
}

dotenv.config({ path: projectEnvPath(__dirname) });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations'
  },
  datasource: {
    url: env('DATABASE_URL')
  }
});
`;

backup(envPath);
if (fs.existsSync(configPath)) backup(configPath);
fs.writeFileSync(envPath, next, 'utf8');
fs.mkdirSync(path.dirname(configPath), { recursive: true });
fs.writeFileSync(configPath, config, 'utf8');

const updated = parseEnv(fs.readFileSync(envPath, 'utf8'));
console.log('Updated .env ports and Prisma env loading.');
console.log('DATABASE_URL target: ' + urlTarget(updated.get('DATABASE_URL') || ''));
console.log('POSTGRES_PORT=' + (updated.get('POSTGRES_PORT') || '(unset)'));
console.log('REDIS_PORT=' + (updated.get('REDIS_PORT') || '(unset)'));
console.log('Password was not printed.');