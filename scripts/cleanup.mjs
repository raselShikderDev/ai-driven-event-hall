#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run') || !args.includes('--apply');
const apply = args.includes('--apply') && !args.includes('--dry-run');
const unknownArgs = args.filter((arg) => arg !== '--dry-run' && arg !== '--apply');
if (unknownArgs.length > 0) {
  console.error('Unknown argument(s): ' + unknownArgs.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
if (!fs.existsSync(path.join(root, 'apps', 'api', 'src', 'modules', 'auth', 'auth.routes.ts'))) {
  console.error('Run this from the EventHall project root after the module move. Nothing was deleted.');
  process.exit(1);
}

const skipDirs = new Set(['node_modules', '.git', 'dist', '.next']);
const listingNames = new Set(['structure.txt', 'Newstructure.txt']);
const oldDirs = [
  'apps/api/src/controllers',
  'apps/api/src/middleware',
  'apps/api/src/routes',
  'apps/api/src/services'
];

function insideRoot(target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
}

function walk(dir, files) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function isBackup(filePath) {
  return path.basename(filePath).includes('.bak-');
}

function isRootListing(filePath) {
  return path.dirname(filePath) === root && listingNames.has(path.basename(filePath));
}

function main() {
  const files = walk(root, []).filter((filePath) => isBackup(filePath) || isRootListing(filePath));
  const blocked = files.filter((filePath) => !insideRoot(filePath) || path.basename(filePath) === '.env');
  if (blocked.length > 0) {
    console.error('Refusing to delete an unsafe path. Nothing was deleted.');
    for (const filePath of blocked) console.error('  ' + filePath);
    process.exitCode = 1;
    return;
  }

  console.log((dryRun ? '[DRY RUN] ' : '') + 'Cleanup targets (' + files.length + '):');
  if (files.length === 0) console.log('  (none)');
  for (const filePath of files) console.log('  ' + path.relative(root, filePath));

  const removableDirs = [];
  if (!dryRun) {
    for (const filePath of files) {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error('Refusing to delete a non-regular file: ' + filePath);
      }
      fs.unlinkSync(filePath);
    }
  }

  for (const relativeDir of oldDirs) {
    const dir = path.join(root, relativeDir);
    if (!fs.existsSync(dir)) continue;
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
    const remaining = fs.readdirSync(dir);
    if (remaining.length === 0 || (dryRun && remaining.every((name) => name.includes('.bak-')))) {
      removableDirs.push(relativeDir);
      if (!dryRun) fs.rmdirSync(dir);
    } else {
      console.error('Left in place because it still contains files: ' + relativeDir);
      for (const name of remaining) console.error('  ' + name);
    }
  }

  if (removableDirs.length > 0) {
    console.log((dryRun ? '[DRY RUN] Empty folders to remove:' : 'Removed empty folders:'));
    for (const relativeDir of removableDirs) console.log('  ' + relativeDir);
  }

  console.log(dryRun
    ? 'No files deleted. Re-run with --apply after npm test --workspace=@eventhall/api passes.'
    : 'Cleanup complete. App source, .env, and the architecture Markdown file were kept.');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}