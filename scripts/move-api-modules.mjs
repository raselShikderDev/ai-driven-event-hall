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
const apiRoot = path.join(root, 'apps', 'api');
if (!fs.existsSync(path.join(apiRoot, 'src', 'app.ts'))) {
  console.error('Run this from the EventHall project root. apps/api/src/app.ts was not found.');
  process.exit(1);
}

const moves = [
  ['apps/api/src/controllers/auth.controller.ts', 'apps/api/src/modules/auth/auth.controller.ts'],
  ['apps/api/src/routes/auth.ts', 'apps/api/src/modules/auth/auth.routes.ts'],
  ['apps/api/src/services/token.ts', 'apps/api/src/modules/auth/auth.service.ts'],
  ['apps/api/src/middleware/auth.ts', 'apps/api/src/modules/auth/auth.middleware.ts'],
  ['apps/api/src/controllers/owner-staff.controller.ts', 'apps/api/src/modules/owner-staff/owner-staff.controller.ts'],
  ['apps/api/src/routes/owner.ts', 'apps/api/src/modules/owner-staff/owner-staff.routes.ts'],
  ['apps/api/src/routes/spaces.ts', 'apps/api/src/modules/spaces/spaces.routes.ts'],
  ['apps/api/src/services/spaces.service.ts', 'apps/api/src/modules/spaces/spaces.service.ts'],
  ['apps/api/src/routes/inquiries.ts', 'apps/api/src/modules/inquiries/inquiries.routes.ts'],
  ['apps/api/src/services/inquiries.service.ts', 'apps/api/src/modules/inquiries/inquiries.service.ts'],
  ['apps/api/src/routes/operations-inquiries.ts', 'apps/api/src/modules/operations-inquiries/operations-inquiries.routes.ts'],
  ['apps/api/src/services/operations-inquiries.service.ts', 'apps/api/src/modules/operations-inquiries/operations-inquiries.service.ts'],
  ['apps/api/src/routes/health.ts', 'apps/api/src/modules/health/health.routes.ts'],
  ['apps/api/src/middleware/errors.ts', 'apps/api/src/shared/errors.ts']
];

const barrels = [
  ['apps/api/src/modules/auth/index.ts', "export * from './auth.routes';\n"],
  ['apps/api/src/modules/owner-staff/index.ts', "export * from './owner-staff.routes';\n"],
  ['apps/api/src/modules/spaces/index.ts', "export * from './spaces.routes';\n"],
  ['apps/api/src/modules/inquiries/index.ts', "export * from './inquiries.routes';\n"],
  ['apps/api/src/modules/operations-inquiries/index.ts', "export * from './operations-inquiries.routes';\n"],
  ['apps/api/src/modules/health/index.ts', "export * from './health.routes';\n"]
];

const moveMap = new Map(moves);
const sourceKeys = new Set(moves.map(([from]) => from));
const targetKeys = new Set(moves.map(([, to]) => to));
const barrelKeys = new Set(barrels.map(([key]) => key));
const importPattern = /(?:from\s+|import\s*\(\s*|import\s+)(['"])(\.[^'"]+)\1/g;
const layerSegment = /(^|\/)(routes|services|controllers|middleware)(\/|$)/;

function absFromKey(key) {
  return path.resolve(root, ...key.split('/'));
}

function keyFromAbs(absPath) {
  const rel = path.relative(root, path.resolve(absPath));
  if (rel === '') return '';
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

function candidatesFor(fromAbs, specifier) {
  const clean = specifier.replace(/\.(tsx?|jsx?|mjs|cjs)$/, '');
  const base = path.resolve(path.dirname(fromAbs), ...clean.split(/[\\/]+/));
  return [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), base + '.js', base + '.mjs'];
}

function resolveCurrent(fromAbs, specifier) {
  for (const candidate of candidatesFor(fromAbs, specifier)) {
    const key = keyFromAbs(candidate);
    if (key && (moveMap.has(key) || fs.existsSync(candidate))) return candidate;
  }
  return null;
}

function willExist(absPath) {
  const key = keyFromAbs(absPath);
  if (!key) return false;
  if (targetKeys.has(key) || barrelKeys.has(key)) return true;
  if (sourceKeys.has(key)) return false;
  return fs.existsSync(absPath);
}

function resolveFinal(fromAbs, specifier) {
  for (const candidate of candidatesFor(fromAbs, specifier)) {
    if (willExist(candidate)) return candidate;
  }
  return null;
}

function relativeSpecifier(fromAbs, targetAbs) {
  let rel = path.relative(path.dirname(fromAbs), targetAbs);
  rel = rel.split(path.sep).join('/').replace(/\.(tsx?|jsx?|mjs|cjs)$/, '');
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel;
}

function replaceQuoted(full, quote, specifier, rewritten) {
  const wrapped = quote + specifier + quote;
  const at = full.lastIndexOf(wrapped);
  if (at < 0) throw new Error('Could not rewrite import ' + specifier);
  return full.slice(0, at) + quote + rewritten + quote + full.slice(at + wrapped.length);
}

function rewriteImports(text, oldAbs, newAbs, label) {
  const changes = [];
  const unresolved = [];
  const next = text.replace(importPattern, (full, quote, specifier) => {
    const resolved = resolveCurrent(oldAbs, specifier);
    if (!resolved) {
      unresolved.push(specifier);
      return full;
    }
    const resolvedKey = keyFromAbs(resolved);
    const targetKey = moveMap.get(resolvedKey) || resolvedKey;
    const rewritten = relativeSpecifier(newAbs, absFromKey(targetKey));
    if (rewritten !== specifier) changes.push(specifier + ' -> ' + rewritten);
    return replaceQuoted(full, quote, specifier, rewritten);
  });
  if (unresolved.length > 0) {
    throw new Error(label + ' has unresolved imports: ' + unresolved.join(', '));
  }
  return { text: next, changes };
}

function brokenImports(text, fromAbs, label) {
  const problems = [];
  const re = new RegExp(importPattern.source, 'g');
  let match;
  while ((match = re.exec(text)) !== null) {
    const specifier = match[2];
    if (layerSegment.test(specifier)) {
      problems.push(label + ' still points at an old layer folder: ' + specifier);
      continue;
    }
    const resolved = resolveFinal(fromAbs, specifier);
    if (!resolved) problems.push(label + ' import will not resolve: ' + specifier);
  }
  return problems;
}

function walkTs(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.includes('.bak')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTs(full, out);
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function backupName(target, stamp) {
  let candidate = target + '.bak-move-' + stamp;
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = target + '.bak-move-' + stamp + '-' + String(suffix);
    suffix += 1;
  }
  return candidate;
}

function main() {
  const missing = moves.filter(([from]) => !fs.existsSync(absFromKey(from)));
  const presentTargets = moves.filter(([, to]) => fs.existsSync(absFromKey(to)));
  if (missing.length === moves.length && presentTargets.length === moves.length) {
    console.log('API files are already in feature folders. Nothing to move.');
    return;
  }
  if (missing.length > 0) {
    console.error('Missing source files. Nothing was written or deleted.');
    for (const [from] of missing) console.error('  ' + from);
    process.exitCode = 1;
    return;
  }

  const planned = moves.map(([from, to]) => {
    const oldAbs = absFromKey(from);
    const newAbs = absFromKey(to);
    const source = fs.readFileSync(oldAbs, 'utf8');
    if (source.trim() === '') throw new Error('Refusing to move an empty file: ' + from);
    const rewritten = rewriteImports(source, oldAbs, newAbs, from);
    return { from, to, oldAbs, newAbs, ...rewritten };
  });

  const sourceAbs = new Set(moves.map(([from]) => absFromKey(from)));
  const stayers = walkTs(apiRoot, []).filter((file) => !sourceAbs.has(file));
  const patched = stayers.map((file) => {
    const key = keyFromAbs(file);
    const source = fs.readFileSync(file, 'utf8');
    const rewritten = rewriteImports(source, file, file, key);
    return { file, key, ...rewritten, changed: rewritten.text !== source };
  });

  const problems = [];
  for (const item of planned) problems.push(...brokenImports(item.text, item.newAbs, item.to));
  for (const item of patched) problems.push(...brokenImports(item.text, item.file, item.key));
  if (problems.length > 0) {
    console.error('Import rewrite is incomplete. Nothing was written or deleted.');
    for (const problem of problems) console.error('  ' + problem);
    process.exitCode = 1;
    return;
  }

  console.log('EventHall API module move');
  console.log('Project root: ' + root);
  console.log('Moves:');
  for (const item of planned) {
    console.log('  ' + item.from + ' -> ' + item.to);
    for (const change of item.changes) console.log('    ' + change);
  }
  console.log('New module entry files:');
  for (const [key] of barrels) console.log('  ' + key);
  console.log('Import updates in files that stay put:');
  const changedStayers = patched.filter((item) => item.changed);
  if (changedStayers.length === 0) console.log('  (none)');
  for (const item of changedStayers) {
    console.log('  ' + item.key);
    for (const change of item.changes) console.log('    ' + change);
  }

  const existingTargets = [...targetKeys, ...barrelKeys].filter((key) => fs.existsSync(absFromKey(key)));
  if (existingTargets.length > 0 && !force) {
    console.error('Target files already exist. Re-run with --force to back them up. Nothing was written or deleted.');
    process.exitCode = 1;
    return;
  }
  if (dryRun) {
    console.log('[DRY RUN] No files written or deleted.');
    return;
  }
  if (!force) {
    console.error('Re-run with --force to apply the move. Nothing was written or deleted.');
    process.exitCode = 1;
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try {
    for (const key of existingTargets) {
      const target = absFromKey(key);
      const backup = backupName(target, stamp);
      fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
      console.log('Backup: ' + key + ' -> ' + path.relative(root, backup));
    }
    for (const item of changedStayers) {
      const backup = backupName(item.file, stamp);
      fs.copyFileSync(item.file, backup, fs.constants.COPYFILE_EXCL);
      console.log('Backup: ' + item.key + ' -> ' + path.relative(root, backup));
    }
    for (const item of planned) {
      fs.mkdirSync(path.dirname(item.newAbs), { recursive: true });
      fs.writeFileSync(item.newAbs, item.text, { encoding: 'utf8', flag: 'w' });
      console.log('Wrote: ' + item.to);
    }
    for (const [key, content] of barrels) {
      const target = absFromKey(key);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'w' });
      console.log('Wrote: ' + key);
    }
    for (const item of changedStayers) {
      fs.writeFileSync(item.file, item.text, { encoding: 'utf8' });
      console.log('Updated imports: ' + item.key);
    }
    for (const item of planned) {
      const backup = backupName(item.oldAbs, stamp);
      fs.copyFileSync(item.oldAbs, backup, fs.constants.COPYFILE_EXCL);
      fs.unlinkSync(item.oldAbs);
      console.log('Moved away: ' + item.from);
    }
    console.log('Module move complete. Run: npm test --workspace=@eventhall/api');
  } catch (error) {
    console.error('Move failed. Check the log before deleting anything manually.');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error('Nothing was written or deleted.');
  process.exitCode = 1;
}