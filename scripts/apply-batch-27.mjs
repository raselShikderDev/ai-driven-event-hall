#!/usr/bin/env node
// Save as scripts/apply-batch-27.mjs; run from the EventHall project root.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const allowed = new Set(['--dry-run', '--force']);
const args = process.argv.slice(2);
if (args.some((arg) => !allowed.has(arg))) {
  console.error('Usage: node scripts/apply-batch-27.mjs [--dry-run] [--force]');
  process.exit(2);
}
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const root = fs.realpathSync(process.cwd());
const required = ['package.json', 'apps/worker/src/index.ts', 'apps/worker/package.json'];
for (const relative of required) {
  if (!fs.existsSync(path.join(root, relative))) {
    console.error('Run from the EventHall project root; missing ' + relative);
    process.exit(1);
  }
}

const policySource = [
  "import { relayOutboxBatch, type NotificationDispatcher, type OutboxRepository, type RelayBatchResult } from './outbox-relayer.service';",
  '',
  "export type NotificationPolicy =",
  '  | { enabled: true; reason: null }',
  "  | { enabled: false; reason: 'NOTIFICATION_PROVIDER_UNCONFIGURED' | 'CONSOLE_DELIVERY_FORBIDDEN_IN_PRODUCTION' };",
  '',
  'export function getNotificationPolicy(',
  "  provider: 'unconfigured' | 'console',",
  "  environment: 'development' | 'test' | 'production'",
  '): NotificationPolicy {',
  "  if (provider === 'unconfigured') {",
  "    return { enabled: false, reason: 'NOTIFICATION_PROVIDER_UNCONFIGURED' };",
  '  }',
  "  if (environment === 'production') {",
  "    return { enabled: false, reason: 'CONSOLE_DELIVERY_FORBIDDEN_IN_PRODUCTION' };",
  '  }',
  '  return { enabled: true, reason: null };',
  '}',
  '',
  'export async function relayIfNotificationsConfigured(',
  '  repository: OutboxRepository,',
  '  dispatcher: NotificationDispatcher,',
  '  options: { batchSize: number; maxRetries: number; now?: Date },',
  '  policy: NotificationPolicy',
  '): Promise<RelayBatchResult | { skipped: true; reason: NonNullable<NotificationPolicy["reason"]> }> {',
  '  if (!policy.enabled) return { skipped: true, reason: policy.reason };',
  '  return relayOutboxBatch(repository, dispatcher, options);',
  '}',
  ''
].join('\n');

const testSource = [
  "import assert from 'node:assert/strict';",
  "import test from 'node:test';",
  "import { getNotificationPolicy, relayIfNotificationsConfigured } from '../src/notification-policy';",
  "import type { OutboxRepository } from '../src/outbox-relayer.service';",
  '',
  "test('unconfigured provider never fetches or advances either outbox', async () => {",
  '  let calls = 0;',
  '  const repository: OutboxRepository = {',
  '    async fetchPendingOutboxEvents() { calls += 1; return []; },',
  '    async markOutboxProcessed() { calls += 1; },',
  '    async markOutboxFailed() { calls += 1; },',
  '    async fetchPendingInquiryOutbox() { calls += 1; return []; },',
  '    async markInquiryOutboxPublished() { calls += 1; }',
  '  };',
  "  const policy = getNotificationPolicy('unconfigured', 'development');",
  '  const result = await relayIfNotificationsConfigured(',
  '    repository,',
  "    { async dispatch() { throw new Error('Must not dispatch'); } },",
  '    { batchSize: 10, maxRetries: 5 },',
  '    policy',
  '  );',
  "  assert.deepEqual(result, { skipped: true, reason: 'NOTIFICATION_PROVIDER_UNCONFIGURED' });",
  '  assert.equal(calls, 0);',
  '});',
  '',
  "test('console provider is disabled in production, including stale scheduled jobs', async () => {",
  '  let called = false;',
  '  const repository: OutboxRepository = {',
  "    async fetchPendingOutboxEvents() { called = true; throw new Error('Unexpected query'); },",
  '    async markOutboxProcessed() { called = true; },',
  '    async markOutboxFailed() { called = true; },',
  '    async fetchPendingInquiryOutbox() { called = true; return []; },',
  '    async markInquiryOutboxPublished() { called = true; }',
  '  };',
  "  const policy = getNotificationPolicy('console', 'production');",
  '  assert.equal(policy.enabled, false);',
  '  const result = await relayIfNotificationsConfigured(',
  '    repository,',
  "    { async dispatch() { throw new Error('Unexpected dispatch'); } },",
  '    { batchSize: 10, maxRetries: 5 },',
  '    policy',
  '  );',
  "  assert.deepEqual(result, { skipped: true, reason: 'CONSOLE_DELIVERY_FORBIDDEN_IN_PRODUCTION' });",
  '  assert.equal(called, false);',
  '});',
  '',
  "test('explicit console mode in development may relay a test event', async () => {",
  '  let processed = 0;',
  '  let dispatched = 0;',
  '  const repository: OutboxRepository = {',
  '    async fetchPendingOutboxEvents() {',
  "      return [{ id: 'evt-test', aggregateType: 'TEST', aggregateId: 'test', eventType: 'test.event', payload: {}, retryCount: 0 }];",
  '    },',
  '    async markOutboxProcessed() { processed += 1; },',
  '    async markOutboxFailed() { throw new Error("Unexpected failure"); },',
  '    async fetchPendingInquiryOutbox() { return []; },',
  '    async markInquiryOutboxPublished() {}',
  '  };',
  '  const result = await relayIfNotificationsConfigured(',
  '    repository,',
  '    { async dispatch() { dispatched += 1; } },',
  '    { batchSize: 10, maxRetries: 5 },',
  "    getNotificationPolicy('console', 'development')",
  '  );',
  '  assert.equal(dispatched, 1);',
  '  assert.equal(processed, 1);',
  '  assert.equal("skipped" in result, false);',
  '});',
  ''
].join('\n');

function withinRoot(target) {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
function safeTarget(relative) {
  if (!relative || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) throw new Error('Absolute/empty path forbidden: ' + relative);
  const parts = relative.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes(':'))) throw new Error('Invalid path: ' + relative);
  const target = path.resolve(root, ...parts);
  if (!withinRoot(target)) throw new Error('Path escapes project root: ' + relative);
  let ancestor = path.dirname(target);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('Missing project ancestor: ' + relative);
    ancestor = parent;
  }
  const actual = fs.realpathSync(ancestor);
  if (actual !== root && !withinRoot(actual)) throw new Error('Parent symlink escapes project root: ' + relative);
  return target;
}
function replaceExactlyOnce(text, before, after, relative) {
  const first = text.indexOf(before);
  if (first < 0 || text.indexOf(before, first + before.length) >= 0) throw new Error('Expected one patch anchor in ' + relative + ': ' + before.slice(0, 65));
  return text.slice(0, first) + after + text.slice(first + before.length);
}
function patchWorker(source) {
  const file = 'apps/worker/src/index.ts';
  let output = replaceExactlyOnce(
    source,
    "import { createNotificationDispatcher, relayOutboxBatch } from './outbox-relayer.service';",
    "import { createNotificationDispatcher } from './outbox-relayer.service';\nimport { getNotificationPolicy, relayIfNotificationsConfigured } from './notification-policy';",
    file
  );
  output = replaceExactlyOnce(
    output,
    '  const dispatcher = createNotificationDispatcher(workerConfig.notificationProvider);',
    '  const dispatcher = createNotificationDispatcher(workerConfig.notificationProvider);\n  const notificationPolicy = getNotificationPolicy(workerConfig.notificationProvider, workerConfig.environment);',
    file
  );
  const schedule = [
    '  await queue.upsertJobScheduler(',
    "    'outbox-relay-scheduler',",
    '    { every: workerConfig.outboxPollIntervalMs },',
    '    { name: JOB_OUTBOX_RELAY, data: {} }',
    '  );'
  ].join('\n');
  output = replaceExactlyOnce(
    output,
    schedule,
    '  if (notificationPolicy.enabled) {\n' + schedule.split('\n').map((line) => '  ' + line).join('\n') +
      "\n  } else {\n    console.warn('[worker] outbox relay disabled: ' + notificationPolicy.reason + '; hold sweep remains scheduled.');\n  }",
    file
  );
  output = replaceExactlyOnce(
    output,
    'return await relayOutboxBatch(prismaOutboxRepository, dispatcher, {',
    'return await relayIfNotificationsConfigured(prismaOutboxRepository, dispatcher, {',
    file
  );
  output = replaceExactlyOnce(
    output,
    'maxRetries: workerConfig.outboxMaxRetries\n        });',
    'maxRetries: workerConfig.outboxMaxRetries\n        }, notificationPolicy);',
    file
  );
  return output;
}
function patchPackage(source) {
  const file = 'apps/worker/package.json';
  const pkg = JSON.parse(source);
  if (pkg.name !== '@eventhall/worker' || pkg.scripts?.test !== 'tsx --test test/worker.test.ts') {
    throw new Error('Unexpected worker test script or workspace; no files written. Inspect ' + file);
  }
  return replaceExactlyOnce(source, 'tsx --test test/worker.test.ts', 'tsx --test test/worker.test.ts test/notification-policy.test.ts', file);
}
const manifest = new Map([
  ['apps/worker/src/notification-policy.ts', policySource],
  ['apps/worker/test/notification-policy.test.ts', testSource],
  ['apps/worker/src/index.ts', patchWorker(fs.readFileSync(safeTarget('apps/worker/src/index.ts'), 'utf8'))],
  ['apps/worker/package.json', patchPackage(fs.readFileSync(safeTarget('apps/worker/package.json'), 'utf8'))]
]);
const entries = [...manifest].map(([relative, content]) => ({ relative, target: safeTarget(relative), content }));
const newPaths = new Set(['apps/worker/src/notification-policy.ts', 'apps/worker/test/notification-policy.test.ts']);
for (const { relative, target } of entries) {
  if (fs.existsSync(target) && (!fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink())) throw new Error('Refusing symlink or non-file: ' + relative);
  if (!fs.existsSync(target) && !newPaths.has(relative)) throw new Error('Required existing target missing: ' + relative);
  if (typeof manifest.get(relative) !== 'string') throw new Error('Missing manifest content: ' + relative);
}
console.log('Batch 27 targets:');
for (const { relative, target } of entries) console.log('  ' + relative + ' — ' + (fs.existsSync(target) ? 'modify' : 'create'));
const existing = entries.filter(({ target }) => fs.existsSync(target));
if (existing.length && !force) {
  console.error('Existing targets require --force (timestamped backups); no files written.');
  process.exit(1);
}
if (dryRun) {
  console.log('[DRY RUN] No files written.');
  process.exit(0);
}
try {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const { relative, target } of existing) {
    let backup = target + '.bak-' + stamp;
    for (let i = 1; fs.existsSync(backup); i++) backup = target + '.bak-' + stamp + '-' + i;
    fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
    console.log('Backup: ' + path.relative(root, backup));
  }
  for (const { relative, target, content } of entries) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { encoding: 'utf8', flag: fs.existsSync(target) ? 'w' : 'wx' });
    console.log('Wrote: ' + relative);
  }
  console.log('Batch 27 applied.');
} catch (error) {
  console.error('Write failed; existing files have backups. ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}